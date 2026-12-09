// Fordefi group → app roles for email-login sessions, resolved on every request.
// spec: docs/product-specs/api-authorization-fordefi-roles.md
use std::collections::HashMap;

use serde::Deserialize;
use sqlx::PgPool;
use uuid::Uuid;

pub const DEFAULT_MAX_AGE_SECS: u32 = 900;

#[derive(Debug, Clone, Deserialize)]
pub struct RoleVault {
    pub vault_id: String,
    pub vault_address: String,
}

#[derive(Debug, Clone, Deserialize)]
pub struct FordefiRole {
    pub group: String,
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

    pub fn holds(&self, role: &str, groups: &[(String, String)]) -> bool {
        self.roles.get(role).is_some_and(|r| {
            groups
                .iter()
                .any(|(id, name)| *id == r.group || *name == r.group)
        })
    }

    pub fn app_roles(&self, groups: &[(String, String)]) -> Vec<String> {
        let mut out: Vec<String> = self
            .roles
            .iter()
            .filter(|(key, _)| self.holds(key, groups))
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
    let groups =
        shared::fordefi::memberships::fresh_groups(pool, account_id, config.max_age_secs).await?;
    Ok(config.app_roles(&groups))
}
