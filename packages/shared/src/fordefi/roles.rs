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

pub type RoleMap = HashMap<String, FordefiRole>;

/// `Ok(None)` when the value is absent or blank.
pub fn parse_roles(raw: Option<&str>) -> Result<Option<RoleMap>, serde_json::Error> {
    match raw.filter(|v| !v.trim().is_empty()) {
        None => Ok(None),
        Some(raw) => serde_json::from_str(raw).map(Some),
    }
}

/// Every vault id a role in the map is held through.
pub fn role_vault_ids(roles: &RoleMap) -> Vec<String> {
    let mut ids: Vec<String> = roles
        .values()
        .flat_map(|r| r.vaults.values().map(|v| v.vault_id.clone()))
        .collect();
    ids.sort();
    ids.dedup();
    ids
}
