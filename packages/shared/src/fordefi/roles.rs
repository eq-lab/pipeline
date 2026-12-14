// The `FORDEFI_ROLES` map (signing role → user group and/or role vaults), shared by the API (role resolution) and the worker (invites).
// spec: docs/product-specs/api-authorization-fordefi-roles.md
use std::collections::HashMap;

use serde::Deserialize;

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

impl FordefiRole {
    /// Whether a user holds this role: a role with `vaults` through access to one of them
    /// (`on_vault(vault_id)`), a role without `vaults` through its `group` (`in_group(id or name)`).
    pub fn held_by(
        &self,
        in_group: impl Fn(&str) -> bool,
        on_vault: impl Fn(&str) -> bool,
    ) -> bool {
        if self.vaults.is_empty() {
            return self.group.as_deref().is_some_and(in_group);
        }
        self.vaults.values().any(|v| on_vault(&v.vault_id))
    }
}

pub type RoleMap = HashMap<String, FordefiRole>;

/// `Ok(None)` when the value is absent or blank.
pub fn parse_roles(raw: Option<&str>) -> Result<Option<RoleMap>, serde_json::Error> {
    match raw.filter(|v| !v.trim().is_empty()) {
        None => Ok(None),
        Some(raw) => serde_json::from_str(raw).map(Some),
    }
}
