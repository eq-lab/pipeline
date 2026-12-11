// Fordefi vault-group access (vault roles) or user group (roles without a vault) → app roles for email-login sessions, resolved on every request.
// spec: docs/product-specs/api-authorization-fordefi-roles.md
use std::collections::{HashMap, HashSet};

use serde::Deserialize;
use shared::fordefi::memberships;
use sqlx::PgPool;
use uuid::Uuid;

pub const DEFAULT_MAX_AGE_SECS: u32 = 900;

#[derive(Debug, Clone, Default)]
pub struct Access {
    pub groups: Vec<(String, String)>,
    pub vaults: HashSet<String>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct RoleVault {
    pub vault_id: String,
    pub vault_address: String,
}

#[derive(Debug, Clone, Deserialize)]
pub struct FordefiRole {
    #[serde(default)]
    pub group: Option<String>,
    pub app_roles: Vec<String>,
    #[serde(default)]
    pub vaults: HashMap<i64, RoleVault>,
}

#[derive(Debug, Clone)]
pub struct FordefiRoles {
    pub roles: HashMap<String, FordefiRole>,
    pub max_age_secs: u32,
}

impl FordefiRoles {
    pub fn from_env() -> Option<Self> {
        Self::parse(|k| std::env::var(k).ok())
    }

    pub fn parse(env: impl Fn(&str) -> Option<String>) -> Option<Self> {
        let Some(raw) = env("FORDEFI_ROLES").filter(|v| !v.trim().is_empty()) else {
            tracing::warn!("FORDEFI_ROLES not set — Fordefi roles for email sign-in disabled");
            return None;
        };
        let roles = match serde_json::from_str(&raw) {
            Ok(roles) => roles,
            Err(e) => {
                tracing::error!("FORDEFI_ROLES is not valid JSON ({e}) — Fordefi roles disabled");
                return None;
            }
        };
        let max_age_secs = env("FORDEFI_ROLE_SYNC_MAX_AGE_SECS")
            .and_then(|v| v.trim().parse().ok())
            .filter(|&s| s > 0)
            .unwrap_or(DEFAULT_MAX_AGE_SECS);
        Some(Self {
            roles,
            max_age_secs,
        })
    }

    pub fn holds(&self, role: &str, access: &Access, chain_id: Option<i64>) -> bool {
        let Some(r) = self.roles.get(role) else {
            return false;
        };
        if r.vaults.is_empty() {
            return r
                .group
                .as_ref()
                .is_some_and(|g| access.groups.iter().any(|(id, name)| id == g || name == g));
        }
        r.vaults
            .iter()
            .filter(|(c, _)| chain_id.is_none_or(|x| x == **c))
            .any(|(_, v)| access.vaults.contains(&v.vault_id))
    }

    pub fn app_roles(&self, access: &Access) -> Vec<String> {
        let mut out: Vec<String> = self
            .roles
            .iter()
            .filter(|(key, _)| self.holds(key, access, None))
            .flat_map(|(_, r)| r.app_roles.iter().cloned())
            .collect();
        out.sort();
        out.dedup();
        out
    }
}

pub async fn resolve_email_roles(
    pool: &PgPool,
    config: Option<&FordefiRoles>,
    account_id: Uuid,
) -> Result<Vec<String>, sqlx::Error> {
    let Some(config) = config else {
        return Ok(Vec::new());
    };
    Ok(config.app_roles(&fresh_access(pool, config, account_id).await?))
}

pub async fn fresh_access(
    pool: &PgPool,
    config: &FordefiRoles,
    account_id: Uuid,
) -> Result<Access, sqlx::Error> {
    let age = config.max_age_secs;
    let role_vaults: Vec<(&String, &String)> = config
        .roles
        .iter()
        .flat_map(|(role, r)| r.vaults.values().map(move |v| (role, &v.vault_id)))
        .collect();
    let ids: Vec<String> = role_vaults.iter().map(|(_, v)| (*v).clone()).collect();
    let open = memberships::fresh_unrestricted(pool, &ids, age).await?;
    for (vault, group) in &open {
        let roles: Vec<&String> = role_vaults
            .iter()
            .filter(|(_, v)| *v == vault)
            .map(|(r, _)| *r)
            .collect();
        tracing::warn!(
            ?roles,
            vault,
            vault_group = group,
            "a role vault is in a Fordefi vault group open to everyone; it grants no role"
        );
    }
    let listed = memberships::fresh_listed(pool, &ids, age).await?;
    for (role, vault) in role_vaults.iter().filter(|(_, v)| !listed.contains(v)) {
        tracing::warn!(
            role,
            vault,
            "a role vault is in no listed Fordefi vault group of a fresh sync \
             (not in a vault group, not visible to the API user, or no fresh sync); it grants no role"
        );
    }
    Ok(Access {
        groups: memberships::fresh_groups(pool, account_id, age).await?,
        vaults: memberships::fresh_vaults(pool, account_id, age)
            .await?
            .into_iter()
            .filter(|v| !open.iter().any(|(o, _)| o == v))
            .collect(),
    })
}
