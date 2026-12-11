-- Fordefi vault-group access of verified accounts, and vaults in an unrestricted vault group, replaced by each successful sync (#2648). spec: docs/product-specs/api-authorization-fordefi-roles.md
CREATE TABLE fordefi_vault_access (
    account_id       UUID        NOT NULL REFERENCES accounts (id) ON DELETE CASCADE,
    fordefi_user_id  TEXT        NOT NULL,
    vault_id         TEXT        NOT NULL,
    synced_at        TIMESTAMPTZ NOT NULL,
    PRIMARY KEY (account_id, vault_id)
);

CREATE TABLE fordefi_unrestricted_vaults (
    vault_id          TEXT        NOT NULL,
    vault_group_id    TEXT        NOT NULL,
    vault_group_name  TEXT        NOT NULL,
    synced_at         TIMESTAMPTZ NOT NULL,
    PRIMARY KEY (vault_id, vault_group_id)
);
