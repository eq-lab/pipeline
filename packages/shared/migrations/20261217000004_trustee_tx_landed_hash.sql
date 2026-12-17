-- Migration: on-chain hash of a trustee transaction that Fordefi re-sequenced (#2890).
-- Rollback: DROP INDEX trustee_transactions_landed_hash_uq; ALTER TABLE trustee_transactions DROP COLUMN landed_hash;
ALTER TABLE trustee_transactions
    ADD COLUMN landed_hash TEXT CHECK (landed_hash ~ '^[0-9a-f]{64}$');

CREATE UNIQUE INDEX trustee_transactions_landed_hash_uq
    ON trustee_transactions (chain_id, landed_hash);
