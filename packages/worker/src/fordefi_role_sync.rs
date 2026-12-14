// Periodic sync of Fordefi user-group membership and vault-group access onto verified accounts.
// spec: docs/product-specs/api-authorization-fordefi-roles.md
use std::time::Duration;

use shared::fordefi::memberships::{listed_vaults, memberships, replace, vault_access, Snapshot};
use shared::fordefi::{FordefiClient, FordefiSettings};
use sqlx::PgPool;

pub const DEFAULT_INTERVAL_SECS: u64 = 300;

pub fn interval_from_env() -> Duration {
    Duration::from_secs(
        std::env::var("FORDEFI_ROLE_SYNC_INTERVAL_SECS")
            .ok()
            .and_then(|v| v.trim().parse().ok())
            .filter(|&s| s > 0)
            .unwrap_or(DEFAULT_INTERVAL_SECS),
    )
}

fn role_vault_ids(raw: Option<&str>) -> Vec<String> {
    let roles: serde_json::Value = raw
        .and_then(|r| serde_json::from_str(r).ok())
        .unwrap_or_default();
    let vaults = roles.as_object().into_iter().flat_map(|m| m.values());
    vaults
        .filter_map(|r| r.get("vaults")?.as_object())
        .flat_map(|m| m.values())
        .filter_map(|v| Some(v.get("vault_id")?.as_str()?.to_owned()))
        .collect()
}

pub async fn sync_once(client: &FordefiClient, pool: &PgPool) -> anyhow::Result<(u64, u64)> {
    let users = client.list_users().await?;
    let groups = client.list_vault_groups().await?;
    let mut vaults = client.list_vaults(&groups).await?;
    let role_vaults = role_vault_ids(std::env::var("FORDEFI_ROLES").ok().as_deref());
    vaults.retain(|v| role_vaults.contains(&v.id));
    let (vault_access, unrestricted) = vault_access(&users, &groups, &vaults);
    let snapshot = Snapshot {
        memberships: memberships(&users),
        vault_access,
        unrestricted,
        listed: listed_vaults(&groups, &vaults),
    };
    Ok(replace(pool, &snapshot).await?)
}

pub async fn run_fordefi_role_sync_job(
    settings: FordefiSettings,
    pool: PgPool,
    interval: Duration,
) {
    let client = FordefiClient::new(settings, None);
    let mut ticker = tokio::time::interval(interval);
    loop {
        ticker.tick().await;
        match sync_once(&client, &pool).await {
            Ok((groups, vaults)) => {
                tracing::info!(
                    memberships = groups,
                    vault_access = vaults,
                    "fordefi role sync done"
                );
            }
            Err(e) => tracing::error!(error = %format!("{e:#}"), "fordefi role sync failed"),
        }
    }
}

#[cfg(test)]
mod tests {
    #[test]
    fn role_vault_ids_reads_configured_vaults() {
        let raw = r#"{"a":{"app_roles":[],"vaults":{"1":{"vault_id":"v1","vault_address":"x"}}},"b":{"group":"g","app_roles":[]}}"#;
        assert_eq!(super::role_vault_ids(Some(raw)), vec!["v1"]);
        assert!(super::role_vault_ids(None).is_empty());
    }
}
