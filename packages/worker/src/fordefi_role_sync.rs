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

pub async fn sync_once(client: &FordefiClient, pool: &PgPool) -> anyhow::Result<(u64, u64)> {
    let users = client.list_users().await?;
    let groups = client.list_vault_groups().await?;
    let vaults = client.list_vaults(&groups).await?;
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
