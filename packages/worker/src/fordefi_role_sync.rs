// Periodic sync of Fordefi user-group membership and vault-group access onto verified accounts.
// spec: docs/product-specs/api-authorization-fordefi-roles.md
use std::time::Duration;

use shared::fordefi::memberships::{
    invitees, listed_vaults, memberships, replace, vault_access, Snapshot,
};
use shared::fordefi::roles::{parse_roles, RoleMap};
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

/// The roles of `FORDEFI_ROLES` (the API's value); absent or invalid → none, so nobody is invited.
pub fn invite_roles(raw: Option<&str>) -> RoleMap {
    match parse_roles(raw) {
        Ok(Some(roles)) => roles,
        Ok(None) => {
            tracing::warn!("FORDEFI_ROLES not set on the worker — no trustee accounts are invited");
            RoleMap::new()
        }
        Err(e) => {
            tracing::error!(
                "FORDEFI_ROLES is not valid JSON ({e}) — no trustee accounts are invited"
            );
            RoleMap::new()
        }
    }
}

pub async fn sync_once(client: &FordefiClient, pool: &PgPool) -> anyhow::Result<(u64, u64)> {
    let users = client.list_users().await?;
    let groups = client.list_vault_groups().await?;
    let vaults = client.list_vaults(&groups).await?;
    let (vault_access, unrestricted) = vault_access(&users, &groups, &vaults);
    let roles = invite_roles(std::env::var("FORDEFI_ROLES").ok().as_deref());
    let memberships = memberships(&users);
    let snapshot = Snapshot {
        invite: invitees(&memberships, &vault_access, &roles),
        memberships,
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
    let chains = crate::fordefi_role_check::stellar_chains_from_env();
    let roles = parse_roles(std::env::var("FORDEFI_ROLES").ok().as_deref())
        .ok()
        .flatten();
    let mut ticker = tokio::time::interval(interval);
    loop {
        ticker.tick().await;
        if let Some(roles) = &roles {
            for chain in &chains {
                chain.check(roles).await;
            }
        }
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
    use super::invite_roles;
    use shared::fordefi::memberships::{invitees, Membership, VaultAccess};

    #[test]
    fn only_users_that_hold_a_configured_role_are_invited() {
        let raw = r#"{"a":{"group":"ga","app_roles":["trustee"],"vaults":{"1":{"vault_id":"v1","vault_address":"x"},"2":{"vault_id":"v2","vault_address":"y"}}},"b":{"group":"g","app_roles":["originator"]}}"#;
        assert_eq!(invite_roles(Some(raw)).len(), 2);
        assert!(invite_roles(None).is_empty());
        assert!(invite_roles(Some("{not json")).is_empty());
        let access = |email: &str, vault: &str| VaultAccess {
            email: email.into(),
            fordefi_user_id: email.into(),
            vault_id: vault.into(),
        };
        let member = |email: &str, id: &str, name: &str| Membership {
            email: email.into(),
            fordefi_user_id: email.into(),
            group_id: id.into(),
            group_name: name.into(),
        };
        let vaults = [
            access("b@x.io", "v1"),
            access("a@x.io", "v2"),
            access("b@x.io", "v2"),
            access("c@x.io", "other"),
        ];
        let groups = [
            member("d@x.io", "gid-1", "g"),
            member("e@x.io", "g", "renamed"),
            member("f@x.io", "gid-2", "ga"),
            member("c@x.io", "gid-3", "other-group"),
        ];
        assert_eq!(
            invitees(&groups, &vaults, &invite_roles(Some(raw))),
            ["a@x.io", "b@x.io", "d@x.io", "e@x.io"],
            "role-vault users and group-only role members by group name or id; \
             a vault role's group, other vaults and other groups invite no one"
        );
        assert!(invitees(&groups, &vaults, &invite_roles(None)).is_empty());
    }
}
