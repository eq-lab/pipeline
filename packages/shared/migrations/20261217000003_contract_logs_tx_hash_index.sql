-- Migration: index contract_logs by (chain_id, tx_hash) for the trustee tx status lookup (#2859).
--
-- Rollback:
-- DROP INDEX IF EXISTS idx_contract_logs_chain_tx_hash;

CREATE INDEX IF NOT EXISTS idx_contract_logs_chain_tx_hash
    ON contract_logs (chain_id, tx_hash);
