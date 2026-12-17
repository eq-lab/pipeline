CREATE TABLE trustee_transactions (
    id                   BIGSERIAL PRIMARY KEY,
    chain_id             BIGINT NOT NULL,
    hash                 TEXT NOT NULL CHECK (hash ~ '^[0-9a-f]{64}$'),
    unsigned_xdr         TEXT NOT NULL,
    contract_address     TEXT NOT NULL,
    function             TEXT NOT NULL,
    args                 JSONB NOT NULL,
    target_address       TEXT,
    target_function      TEXT,
    target_args          JSONB,
    description          TEXT NOT NULL,
    known                BOOLEAN NOT NULL,
    initiator_email      TEXT,
    initiator_role       TEXT NOT NULL,
    created_at           TIMESTAMPTZ NOT NULL DEFAULT now(),
    valid_until          TIMESTAMPTZ,
    status               TEXT NOT NULL DEFAULT 'not_on_chain'
                         CHECK (status IN ('not_on_chain', 'executed', 'failed', 'expired', 'unknown')),
    ledger               BIGINT,
    closed_at            TIMESTAMPTZ,
    signed_hash_mismatch TEXT CHECK (signed_hash_mismatch ~ '^[0-9a-f]{64}$'),
    UNIQUE (chain_id, hash)
);

CREATE INDEX trustee_transactions_created_idx ON trustee_transactions (created_at DESC, id DESC);
