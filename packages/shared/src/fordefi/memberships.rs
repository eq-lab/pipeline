// Fordefi user-group membership of verified accounts, matched by lowercased email.
// spec: docs/product-specs/api-authorization-fordefi-roles.md
use std::collections::HashMap;

use sqlx::PgPool;
use uuid::Uuid;

use super::{FordefiUser, FordefiUserGroup};

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Membership {
    pub email: String,
    pub fordefi_user_id: String,
    pub group_id: String,
    pub group_name: String,
}

pub fn memberships(users: &[FordefiUser], groups: &[FordefiUserGroup]) -> Vec<Membership> {
    let emails: HashMap<&str, String> = users
        .iter()
        .filter(|u| u.user_type == "person" && u.state == "active")
        .filter_map(|u| Some((u.id.as_str(), u.email.as_deref()?.trim().to_lowercase())))
        .filter(|(_, e)| !e.is_empty())
        .collect();
    groups
        .iter()
        .flat_map(|g| {
            let emails = &emails;
            g.users.iter().filter_map(move |u| {
                Some(Membership {
                    email: emails.get(u.id.as_str())?.clone(),
                    fordefi_user_id: u.id.clone(),
                    group_id: g.id.clone(),
                    group_name: g.name.clone(),
                })
            })
        })
        .collect()
}

pub async fn replace(pool: &PgPool, rows: &[Membership]) -> Result<u64, sqlx::Error> {
    let col = |f: fn(&Membership) -> &String| rows.iter().map(f).cloned().collect::<Vec<_>>();
    let mut tx = pool.begin().await?;
    sqlx::query("DELETE FROM fordefi_group_memberships")
        .execute(&mut *tx)
        .await?;
    let inserted = sqlx::query(
        "INSERT INTO fordefi_group_memberships \
           (account_id, fordefi_user_id, group_id, group_name, synced_at) \
         SELECT a.id, m.user_id, m.group_id, m.group_name, now() \
         FROM UNNEST($1::text[], $2::text[], $3::text[], $4::text[]) \
           AS m(email, user_id, group_id, group_name) \
         JOIN accounts a ON a.email = lower(btrim(m.email)) AND a.email_verified_at IS NOT NULL \
         ON CONFLICT DO NOTHING",
    )
    .bind(col(|m| &m.email))
    .bind(col(|m| &m.fordefi_user_id))
    .bind(col(|m| &m.group_id))
    .bind(col(|m| &m.group_name))
    .execute(&mut *tx)
    .await?
    .rows_affected();
    tx.commit().await?;
    Ok(inserted)
}

pub async fn fresh_groups(
    pool: &PgPool,
    account_id: Uuid,
    max_age_secs: u32,
) -> Result<Vec<(String, String)>, sqlx::Error> {
    sqlx::query_as(
        "SELECT group_id, group_name FROM fordefi_group_memberships \
         WHERE account_id = $1 \
           AND synced_at > now() - make_interval(secs => $2::double precision)",
    )
    .bind(account_id)
    .bind(f64::from(max_age_secs))
    .fetch_all(pool)
    .await
}
