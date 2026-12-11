-- Vaults the last successful Fordefi sync saw in at least one listed vault group, replaced by each sync (#2662). spec: docs/product-specs/api-authorization-fordefi-roles.md
CREATE TABLE fordefi_listed_vaults (
    vault_id   TEXT        PRIMARY KEY,
    synced_at  TIMESTAMPTZ NOT NULL
);
