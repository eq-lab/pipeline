-- Fordefi user-group membership of verified accounts, replaced by each successful sync (#2612). spec: docs/product-specs/api-authorization-fordefi-roles.md
CREATE TABLE fordefi_group_memberships (
    account_id       UUID        NOT NULL REFERENCES accounts (id) ON DELETE CASCADE,
    fordefi_user_id  TEXT        NOT NULL,
    group_id         TEXT        NOT NULL,
    group_name       TEXT        NOT NULL,
    synced_at        TIMESTAMPTZ NOT NULL,
    PRIMARY KEY (account_id, group_id)
);
