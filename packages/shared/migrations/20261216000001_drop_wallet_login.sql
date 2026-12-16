-- Wallet login is gone (#2828): trustee and originator sessions are email + Fordefi only.
--
-- `auth_users` (the wallet allow-list), `lps.owner_chain_id/owner_address` (its foreign key)
-- and `submitted_loans.originator` (the submitting wallet address) have no reader left.
-- Submission ownership is `originator_account_id` alone; a row written before #2721 that
-- has none is owned by nobody.
--
-- Forward-only; nothing was live, so no data is carried over.

ALTER TABLE lps DROP CONSTRAINT lps_owner_fk;
DROP INDEX IF EXISTS idx_lps_owner;
ALTER TABLE lps DROP COLUMN owner_chain_id, DROP COLUMN owner_address;

DROP TABLE auth_users;

ALTER TABLE submitted_loans DROP COLUMN originator;
