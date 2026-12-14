// Periodic sync of Fordefi user-group membership and vault-group access onto verified accounts.
// spec: docs/product-specs/api-authorization-fordefi-roles.md
use std::time::Duration;

use shared::fordefi::memberships::{
    invitees, listed_vaults, memberships, replace, vault_access, Snapshot,
};
use shared::fordefi::roles::{parse_roles, role_vault_ids};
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

/// The role vaults of `FORDEFI_ROLES` (the API's value); absent or invalid → none, so nobody is invited.
pub fn invite_vaults(raw: Option<&str>) -> Vec<String> {
    match parse_roles(raw) {
        Ok(Some(roles)) => role_vault_ids(&roles),
        Ok(None) => {
            tracing::warn!("FORDEFI_ROLES not set on the worker — no trustee accounts are invited");
            Vec::new()
        }
        Err(e) => {
            tracing::error!(
                "FORDEFI_ROLES is not valid JSON ({e}) — no trustee accounts are invited"
            );
            Vec::new()
        }
    }
}

pub async fn sync_once(client: &FordefiClient, pool: &PgPool) -> anyhow::Result<(u64, u64)> {
    let users = client.list_users().await?;
    let groups = client.list_vault_groups().await?;
    let vaults = client.list_vaults(&groups).await?;
    let (vault_access, unrestricted) = vault_access(&users, &groups, &vaults);
    let role_vaults = invite_vaults(std::env::var("FORDEFI_ROLES").ok().as_deref());
    let snapshot = Snapshot {
        memberships: memberships(&users),
        invite: invitees(&vault_access, &role_vaults),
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
    use super::invite_vaults;
    use shared::fordefi::memberships::{invitees, VaultAccess};

    #[test]
    fn only_users_of_a_configured_role_vault_are_invited() {
        let raw = r#"{"a":{"app_roles":["trustee"],"vaults":{"1":{"vault_id":"v1","vault_address":"x"},"2":{"vault_id":"v2","vault_address":"y"}}},"b":{"group":"g","app_roles":["originator"]}}"#;
        assert_eq!(invite_vaults(Some(raw)), ["v1", "v2"]);
        assert!(invite_vaults(None).is_empty());
        assert!(invite_vaults(Some("{not json")).is_empty());
        let access = |email: &str, vault: &str| VaultAccess {
            email: email.into(),
            fordefi_user_id: email.into(),
            vault_id: vault.into(),
        };
        let rows = [
            access("b@x.io", "v1"),
            access("a@x.io", "v2"),
            access("b@x.io", "v2"),
            access("c@x.io", "other"),
        ];
        assert_eq!(
            invitees(&rows, &invite_vaults(Some(raw))),
            ["a@x.io", "b@x.io"]
        );
        assert!(invitees(&rows, &invite_vaults(None)).is_empty());
    }
}
