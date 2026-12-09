// spec: docs/product-specs/api-authorization-fordefi-roles.md; docs/RELIABILITY.md § DB-backed integration tests
use pipeline_api::fordefi_roles::{resolve_email_roles, FordefiRoles};
use shared::fordefi::memberships::{replace, Membership};
use sqlx::PgPool;
use uuid::Uuid;

const CONFIG: &str = r#"{
  "trustee": { "group": "pipeline-trustee", "app_roles": ["trustee"],
               "vaults": { "99000001": { "vault_id": "v", "vault_address": "G" } } },
  "cash_reporter": { "group": "g-cash", "app_roles": ["trustee"] },
  "originator": { "group": "pipeline-originator", "app_roles": ["originator"] }
}"#;

fn config(vars: &[(&str, &str)]) -> Option<FordefiRoles> {
    FordefiRoles::parse(|k| {
        vars.iter()
            .find(|(n, _)| *n == k)
            .map(|(_, v)| v.to_string())
    })
}

#[test]
fn absent_or_broken_config_disables_roles_and_extra_keys_are_ignored() {
    assert!(config(&[]).is_none());
    assert!(config(&[("FORDEFI_ROLES", " ")]).is_none());
    assert!(config(&[("FORDEFI_ROLES", "{not json")]).is_none());
    let c = config(&[
        ("FORDEFI_ROLES", CONFIG),
        ("FORDEFI_ROLE_SYNC_MAX_AGE_SECS", "x"),
    ])
    .unwrap();
    assert_eq!(c.max_age_secs, 900);
    assert_eq!(c.roles["trustee"].vaults[&99_000_001].vault_id, "v");
    let groups = |g: &[(&str, &str)]| {
        g.iter()
            .map(|(a, b)| (a.to_string(), b.to_string()))
            .collect::<Vec<_>>()
    };
    assert_eq!(
        c.app_roles(&groups(&[
            ("id1", "pipeline-trustee"),
            ("g-cash", "renamed")
        ])),
        ["trustee"]
    );
    assert_eq!(
        c.app_roles(&groups(&[
            ("id2", "pipeline-originator"),
            ("id3", "unmapped")
        ])),
        ["originator"]
    );
    assert!(c.app_roles(&groups(&[("id3", "unmapped")])).is_empty());
}

async fn account(pool: &PgPool, email: &str, verified: bool) -> Uuid {
    let id = Uuid::new_v4();
    sqlx::query(
        "INSERT INTO accounts (id, email, email_verified_at) \
         VALUES ($1, $2, CASE WHEN $3 THEN now() END)",
    )
    .bind(id)
    .bind(email)
    .bind(verified)
    .execute(pool)
    .await
    .unwrap();
    id
}

fn member(email: &str, group: &str) -> Membership {
    Membership {
        email: email.into(),
        fordefi_user_id: format!("fd-{email}"),
        group_id: format!("id-{group}"),
        group_name: group.into(),
    }
}

#[tokio::test]
async fn sync_matches_verified_accounts_and_stale_rows_grant_nothing() {
    let Ok(url) = std::env::var("PIPELINE_PG_TEST_URL") else {
        return;
    };
    let pool = PgPool::connect(&url).await.unwrap();
    shared::migrations::run(&pool, Some(1)).await.unwrap();
    let tag = Uuid::new_v4().simple().to_string();
    let email = |n: &str| format!("{n}-{tag}@example.com");
    let trustee = account(&pool, &email("trustee"), true).await;
    let unverified = account(&pool, &email("unverified"), false).await;
    let no_fordefi_user = account(&pool, &email("nofordefi"), true).await;
    let cfg = config(&[("FORDEFI_ROLES", CONFIG)]).unwrap();
    let roles = |id| resolve_email_roles(&pool, Some(&cfg), id);

    let rows = [
        member(&email("TRUSTEE").to_uppercase(), "pipeline-trustee"),
        member(&email("unverified"), "pipeline-trustee"),
        member(&email("stranger"), "pipeline-trustee"),
    ];
    assert_eq!(replace(&pool, &rows).await.unwrap(), 1);
    assert_eq!(roles(trustee).await.unwrap(), ["trustee"]);
    assert!(roles(unverified).await.unwrap().is_empty());
    assert!(roles(no_fordefi_user).await.unwrap().is_empty());
    assert!(resolve_email_roles(&pool, None, trustee)
        .await
        .unwrap()
        .is_empty());

    sqlx::query(
        "UPDATE fordefi_group_memberships SET synced_at = now() - interval '901 seconds' \
         WHERE account_id = $1",
    )
    .bind(trustee)
    .execute(&pool)
    .await
    .unwrap();
    assert!(roles(trustee).await.unwrap().is_empty());

    assert_eq!(replace(&pool, &rows).await.unwrap(), 1);
    assert_eq!(roles(trustee).await.unwrap(), ["trustee"]);
    assert_eq!(replace(&pool, &[]).await.unwrap(), 0);
    assert!(roles(trustee).await.unwrap().is_empty());
}
