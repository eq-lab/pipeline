-- Migration: an operator can abandon a Stellar trustee transaction that will never land (#3041).
-- Rollback: ALTER TABLE trustee_transactions DROP COLUMN abandoned_by, DROP COLUMN abandoned_at;
--   (and restore the status CHECK without 'abandoned' once no row has it).
ALTER TABLE trustee_transactions
    ADD COLUMN abandoned_by TEXT,
    ADD COLUMN abandoned_at TIMESTAMPTZ;
ALTER TABLE trustee_transactions DROP CONSTRAINT trustee_transactions_status_check;
ALTER TABLE trustee_transactions
    ADD CONSTRAINT trustee_transactions_status_check
    CHECK (status IN ('not_on_chain', 'executed', 'failed', 'expired', 'unknown', 'abandoned'));
