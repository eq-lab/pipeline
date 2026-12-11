-- Trustee actions signed by a Fordefi role vault (#2613). spec: docs/product-specs/trustee-actions.md
CREATE TABLE trustee_actions (
    id UUID PRIMARY KEY,
    chain_id BIGINT NOT NULL,
    type TEXT NOT NULL,
    params JSONB NOT NULL,
    role TEXT NOT NULL,
    vault_id TEXT NOT NULL,
    vault_address TEXT NOT NULL,
    created_by UUID NOT NULL REFERENCES accounts (id),
    idempotency_key TEXT NOT NULL,
    fordefi_tx_id TEXT,
    status TEXT NOT NULL DEFAULT 'queued'
        CHECK (status IN ('queued', 'creating', 'waiting_approval', 'signed', 'submitted',
                          'done', 'failed', 'expired', 'rejected')),
    tx_hash TEXT,
    error TEXT,
    valid_until TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (created_by, idempotency_key)
);

CREATE UNIQUE INDEX trustee_actions_one_open_per_vault ON trustee_actions (vault_id)
    WHERE status IN ('queued', 'creating', 'waiting_approval', 'signed', 'submitted');
CREATE INDEX trustee_actions_chain_status ON trustee_actions (chain_id, status);

-- Append-only: rows are only ever inserted, in the same statement as the status change.
CREATE TABLE trustee_action_status_history (
    id BIGSERIAL PRIMARY KEY,
    action_id UUID NOT NULL REFERENCES trustee_actions (id),
    at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    from_status TEXT,
    to_status TEXT NOT NULL,
    reason TEXT,
    actor UUID REFERENCES accounts (id)
);

CREATE INDEX trustee_action_status_history_action ON trustee_action_status_history (action_id, id);
