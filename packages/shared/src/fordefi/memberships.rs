// Fordefi user-group membership and vault-group access of accounts matched by lowercased email; a user that holds a configured role and has no account gets an invited one.
// spec: docs/product-specs/api-authorization-fordefi-roles.md
use std::collections::HashMap;

use sqlx::PgPool;
use uuid::Uuid;

use super::roles::RoleMap;
use super::{FordefiUser, FordefiVault, FordefiVaultGroup};

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Membership {
    pub email: String,
    pub fordefi_user_id: String,
    pub group_id: String,
    pub group_name: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct VaultAccess {
    pub email: String,
    pub fordefi_user_id: String,
    pub vault_id: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct UnrestrictedVault {
    pub vault_id: String,
    pub vault_group_id: String,
    pub vault_group_name: String,
}

#[derive(Debug, Clone, Default)]
pub struct Snapshot {
    pub memberships: Vec<Membership>,
    pub vault_access: Vec<VaultAccess>,
    pub unrestricted: Vec<UnrestrictedVault>,
    pub listed: Vec<String>,
    /// Emails that get an invited account when none exists: only users that hold a configured role.
    pub invite: Vec<String>,
}

/// The emails that hold a role of `roles`, matched like the API: users of a role vault (`access`
/// already leaves out unrestricted vaults) and members of a vault-less role's `group`; each once.
pub fn invitees(
    memberships: &[Membership],
    access: &[VaultAccess],
    roles: &RoleMap,
) -> Vec<String> {
    let mut emails: Vec<String> = memberships
        .iter()
        .map(|m| &m.email)
        .chain(access.iter().map(|a| &a.email))
        .cloned()
        .collect();
    emails.sort();
    emails.dedup();
    emails.retain(|e| {
        roles.values().any(|r| {
            r.held_by(
                |g| {
                    memberships
                        .iter()
                        .any(|m| &m.email == e && (m.group_id == g || m.group_name == g))
                },
                |v| access.iter().any(|a| &a.email == e && a.vault_id == v),
            )
        })
    });
    emails
}

fn people(users: &[FordefiUser]) -> impl Iterator<Item = (&FordefiUser, String)> {
    users
        .iter()
        .filter(|u| u.user_type == "person" && u.state == "active")
        .filter_map(|u| Some((u, u.email.as_deref()?.trim().to_lowercase())))
        .filter(|(_, e)| !e.is_empty())
}

pub fn memberships(users: &[FordefiUser]) -> Vec<Membership> {
    people(users)
        .flat_map(|(u, email)| {
            u.user_groups.iter().map(move |g| Membership {
                email: email.clone(),
                fordefi_user_id: u.id.clone(),
                group_id: g.id.clone(),
                group_name: g.name.clone(),
            })
        })
        .collect()
}

pub fn vault_access(
    users: &[FordefiUser],
    groups: &[FordefiVaultGroup],
    vaults: &[FordefiVault],
) -> (Vec<VaultAccess>, Vec<UnrestrictedVault>) {
    let by_id: HashMap<&str, &FordefiVaultGroup> =
        groups.iter().map(|g| (g.id.as_str(), g)).collect();
    let (mut access, mut open) = (Vec::new(), Vec::new());
    for v in vaults {
        for g in v
            .vault_groups
            .iter()
            .filter_map(|r| by_id.get(r.id.as_str()))
        {
            let p = &g.permissions.access_permissions;
            if p.access_type != "permitted" {
                open.push(UnrestrictedVault {
                    vault_id: v.id.clone(),
                    vault_group_id: g.id.clone(),
                    vault_group_name: g.name.clone(),
                });
                continue;
            }
            for (u, email) in people(users) {
                let permitted = p.users.iter().any(|x| x.id == u.id)
                    || u.user_groups
                        .iter()
                        .any(|ug| p.user_groups.iter().any(|x| x.id == ug.id));
                if permitted {
                    access.push(VaultAccess {
                        email,
                        fordefi_user_id: u.id.clone(),
                        vault_id: v.id.clone(),
                    });
                }
            }
        }
    }
    access.retain(|a| !open.iter().any(|o| o.vault_id == a.vault_id));
    (access, open)
}

pub fn listed_vaults(groups: &[FordefiVaultGroup], vaults: &[FordefiVault]) -> Vec<String> {
    vaults
        .iter()
        .filter(|v| {
            v.vault_groups
                .iter()
                .any(|r| groups.iter().any(|g| g.id == r.id))
        })
        .map(|v| v.id.clone())
        .collect()
}

pub async fn replace(pool: &PgPool, s: &Snapshot) -> Result<(u64, u64), sqlx::Error> {
    fn col<T>(rows: &[T], f: fn(&T) -> &String) -> Vec<String> {
        rows.iter().map(f).cloned().collect()
    }
    let mut tx = pool.begin().await?;
    for table in [
        "fordefi_group_memberships",
        "fordefi_vault_access",
        "fordefi_unrestricted_vaults",
        "fordefi_listed_vaults",
    ] {
        sqlx::query(&format!("DELETE FROM {table}"))
            .execute(&mut *tx)
            .await?;
    }
    let invited: Vec<Uuid> = sqlx::query_scalar(
        "INSERT INTO accounts (id, email) \
         SELECT gen_random_uuid(), e FROM \
           (SELECT DISTINCT lower(btrim(x)) AS e FROM UNNEST($1::text[]) AS x) emails \
         ON CONFLICT (email) DO NOTHING RETURNING id",
    )
    .bind(&s.invite)
    .fetch_all(&mut *tx)
    .await?;
    for id in invited {
        tracing::info!(account = %id, "trustee account invited from fordefi");
    }
    let rows = &s.memberships;
    let groups = sqlx::query(
        "INSERT INTO fordefi_group_memberships \
           (account_id, fordefi_user_id, group_id, group_name, synced_at) \
         SELECT a.id, m.user_id, m.group_id, m.group_name, now() \
         FROM UNNEST($1::text[], $2::text[], $3::text[], $4::text[]) \
           AS m(email, user_id, group_id, group_name) \
         JOIN accounts a ON a.email = lower(btrim(m.email)) \
         ON CONFLICT DO NOTHING",
    )
    .bind(col(rows, |m| &m.email))
    .bind(col(rows, |m| &m.fordefi_user_id))
    .bind(col(rows, |m| &m.group_id))
    .bind(col(rows, |m| &m.group_name))
    .execute(&mut *tx)
    .await?
    .rows_affected();
    let rows = &s.vault_access;
    let vaults = sqlx::query(
        "INSERT INTO fordefi_vault_access (account_id, fordefi_user_id, vault_id, synced_at) \
         SELECT a.id, m.user_id, m.vault_id, now() \
         FROM UNNEST($1::text[], $2::text[], $3::text[]) AS m(email, user_id, vault_id) \
         JOIN accounts a ON a.email = lower(btrim(m.email)) \
         ON CONFLICT DO NOTHING",
    )
    .bind(col(rows, |m| &m.email))
    .bind(col(rows, |m| &m.fordefi_user_id))
    .bind(col(rows, |m| &m.vault_id))
    .execute(&mut *tx)
    .await?
    .rows_affected();
    let rows = &s.unrestricted;
    sqlx::query(
        "INSERT INTO fordefi_unrestricted_vaults (vault_id, vault_group_id, vault_group_name, synced_at) \
         SELECT u.vault_id, u.group_id, u.group_name, now() \
         FROM UNNEST($1::text[], $2::text[], $3::text[]) AS u(vault_id, group_id, group_name) \
         ON CONFLICT DO NOTHING",
    )
    .bind(col(rows, |u| &u.vault_id))
    .bind(col(rows, |u| &u.vault_group_id))
    .bind(col(rows, |u| &u.vault_group_name))
    .execute(&mut *tx)
    .await?;
    sqlx::query(
        "INSERT INTO fordefi_listed_vaults (vault_id, synced_at) \
         SELECT v, now() FROM UNNEST($1::text[]) AS v ON CONFLICT DO NOTHING",
    )
    .bind(&s.listed)
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok((groups, vaults))
}

const FRESH: &str = "synced_at > now() - make_interval(secs => $2::double precision)";

pub async fn fresh_groups(
    pool: &PgPool,
    account_id: Uuid,
    max_age_secs: u32,
) -> Result<Vec<(String, String)>, sqlx::Error> {
    sqlx::query_as(&format!(
        "SELECT group_id, group_name FROM fordefi_group_memberships \
         WHERE account_id = $1 AND {FRESH}"
    ))
    .bind(account_id)
    .bind(f64::from(max_age_secs))
    .fetch_all(pool)
    .await
}

pub async fn fresh_vaults(
    pool: &PgPool,
    account_id: Uuid,
    max_age_secs: u32,
) -> Result<Vec<String>, sqlx::Error> {
    sqlx::query_scalar(&format!(
        "SELECT vault_id FROM fordefi_vault_access WHERE account_id = $1 AND {FRESH}"
    ))
    .bind(account_id)
    .bind(f64::from(max_age_secs))
    .fetch_all(pool)
    .await
}

pub async fn fresh_unrestricted(
    pool: &PgPool,
    vault_ids: &[String],
    max_age_secs: u32,
) -> Result<Vec<(String, String)>, sqlx::Error> {
    sqlx::query_as(&format!(
        "SELECT vault_id, vault_group_name FROM fordefi_unrestricted_vaults \
         WHERE vault_id = ANY($1) AND {FRESH}"
    ))
    .bind(vault_ids)
    .bind(f64::from(max_age_secs))
    .fetch_all(pool)
    .await
}

pub async fn fresh_listed(
    pool: &PgPool,
    vault_ids: &[String],
    max_age_secs: u32,
) -> Result<Vec<String>, sqlx::Error> {
    sqlx::query_scalar(&format!(
        "SELECT vault_id FROM fordefi_listed_vaults WHERE vault_id = ANY($1) AND {FRESH}"
    ))
    .bind(vault_ids)
    .bind(f64::from(max_age_secs))
    .fetch_all(pool)
    .await
}
