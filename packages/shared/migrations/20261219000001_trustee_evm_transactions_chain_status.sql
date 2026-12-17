-- Migration: on-chain status of EVM trustee transactions (#2914).
-- landed_hash is the hash that actually landed (the reported one, or the one found by content when a
-- speed-up/cancel replaced it); `unknown` is a record that never landed within the worker's horizon.
-- Rollback: DROP INDEX trustee_evm_transactions_landed_hash_key;
--   ALTER TABLE trustee_evm_transactions DROP COLUMN landed_hash, DROP COLUMN block_number, DROP COLUMN block_time;
--   (and restore the status CHECK without 'unknown' once no row has it).
ALTER TABLE trustee_evm_transactions
    ADD COLUMN landed_hash  TEXT CHECK (landed_hash ~ '^[0-9a-f]{64}$'),
    ADD COLUMN block_number BIGINT,
    ADD COLUMN block_time   TIMESTAMPTZ;
ALTER TABLE trustee_evm_transactions DROP CONSTRAINT trustee_evm_transactions_status_check;
ALTER TABLE trustee_evm_transactions
    ADD CONSTRAINT trustee_evm_transactions_status_check
    CHECK (status IN ('not_on_chain', 'executed', 'failed', 'unknown', 'abandoned'));
CREATE UNIQUE INDEX trustee_evm_transactions_landed_hash_key
    ON trustee_evm_transactions (chain_id, landed_hash);
