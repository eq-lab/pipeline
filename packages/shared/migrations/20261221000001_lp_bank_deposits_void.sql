-- Migration: lp_bank_deposits void (#2814) — the trustee can void an unminted
-- deposit whose bank reference was already booked on-chain, so it stops
-- counting as pending. The void is recorded on the row (who, when, why).
--
-- Inverse (rollback) SQL — forward-only migrations, provided for reference only:
--   ALTER TABLE lp_bank_deposits DROP COLUMN voided_at, DROP COLUMN voided_by, DROP COLUMN void_reason;

ALTER TABLE lp_bank_deposits
    ADD COLUMN voided_at   TIMESTAMPTZ,
    ADD COLUMN voided_by   TEXT,
    ADD COLUMN void_reason TEXT,
    ADD CONSTRAINT lp_bank_deposits_void_complete
        CHECK ((voided_at IS NULL) = (voided_by IS NULL) AND (voided_at IS NULL) = (void_reason IS NULL));
