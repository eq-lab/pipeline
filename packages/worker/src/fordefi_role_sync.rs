// Periodic sync of Fordefi user-group membership onto verified accounts.
// spec: docs/product-specs/api-authorization-fordefi-roles.md
use std::time::Duration;

use shared::fordefi::memberships::{memberships, replace};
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

pub async fn sync_once(client: &FordefiClient, pool: &PgPool) -> anyhow::Result<u64> {
    let users = client.list_users().await?;
    let groups = client.list_user_groups().await?;
    Ok(replace(pool, &memberships(&users, &groups)).await?)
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
            Ok(n) => tracing::info!(memberships = n, "fordefi role sync done"),
            Err(e) => tracing::error!(error = %format!("{e:#}"), "fordefi role sync failed"),
        }
    }
}
