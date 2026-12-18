-- Migration: index contract_logs by (chain_id, lower(contract_address), block_timestamp) for the
-- trustee EVM tx status relink candidate query (#2930).
--
-- Rollback:
-- DROP INDEX IF EXISTS idx_contract_logs_chain_address_ts;

CREATE INDEX IF NOT EXISTS idx_contract_logs_chain_address_ts
    ON contract_logs (chain_id, lower(contract_address), block_timestamp);
