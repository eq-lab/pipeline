-- Migration: EVM trustee transactions (#2913), a sibling of trustee_transactions (#2843).
-- A sibling table, not new columns: an EVM record has no hash until the wallet returns one and its
-- identity is (chain, vault, target, calldata, value), while every trustee_transactions column and the
-- worker's Stellar status job assume a hash computed at record time.
-- Rollback: DROP TABLE trustee_evm_transactions;
CREATE TABLE trustee_evm_transactions (
    id               BIGSERIAL PRIMARY KEY,
    record_id        UUID NOT NULL DEFAULT gen_random_uuid() UNIQUE,
    chain_id         BIGINT NOT NULL,
    vault_address    TEXT NOT NULL,
    contract_address TEXT NOT NULL,
    calldata         TEXT NOT NULL CHECK (calldata ~ '^0x([0-9a-f]{2})*$'),
    value            TEXT NOT NULL CHECK (value ~ '^[0-9]+$'),
    function         TEXT NOT NULL,
    args             JSONB NOT NULL,
    target_address   TEXT,
    target_function  TEXT,
    target_args      JSONB,
    description      TEXT NOT NULL,
    known            BOOLEAN NOT NULL,
    initiator_email  TEXT,
    initiator_role   TEXT NOT NULL,
    created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
    status           TEXT NOT NULL DEFAULT 'not_on_chain'
                     CHECK (status IN ('not_on_chain', 'executed', 'failed', 'abandoned')),
    reported_hash    TEXT CHECK (reported_hash ~ '^[0-9a-f]{64}$'),
    abandoned_by     TEXT,
    abandoned_at     TIMESTAMPTZ,
    UNIQUE (chain_id, reported_hash)
);

CREATE INDEX trustee_evm_transactions_pending_idx
    ON trustee_evm_transactions (chain_id, vault_address, contract_address)
    WHERE status = 'not_on_chain';
CREATE INDEX trustee_evm_transactions_created_idx
    ON trustee_evm_transactions (created_at DESC, id DESC);
