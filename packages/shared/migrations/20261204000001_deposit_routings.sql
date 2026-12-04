-- Deposit routing (#2466): the relayer moves each screened LP deposit from the temporary vault
-- to wallet 1 (clean) or wallet 2 (flagged). spec: docs/product-specs/deposit-routing.md
CREATE TABLE deposit_routing_cutovers (
    chain_id BIGINT PRIMARY KEY,
    routing_from TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE deposit_routings (
    id BIGSERIAL PRIMARY KEY,
    log_id BIGINT NOT NULL UNIQUE REFERENCES contract_logs (id),
    chain_id BIGINT NOT NULL,
    request_id NUMERIC NOT NULL,
    verdict SMALLINT NOT NULL CHECK (verdict IN (1, 2)),
    destination_kind TEXT NOT NULL CHECK (destination_kind IN ('clean', 'flagged')),
    destination_address TEXT NOT NULL,
    amount NUMERIC NOT NULL,
    status TEXT NOT NULL DEFAULT 'new'
        CHECK (status IN ('new', 'sending', 'pending', 'completed', 'failed', 'unknown')),
    idempotence_id TEXT,
    transfer_id TEXT,
    tx_hash TEXT,
    last_error TEXT,
    attempts INT NOT NULL DEFAULT 0,
    next_attempt_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    sent_at TIMESTAMPTZ,
    completed_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_deposit_routings_chain_status ON deposit_routings (chain_id, status);
