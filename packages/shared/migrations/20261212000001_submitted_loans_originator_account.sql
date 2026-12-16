-- Migration: submissions record the submitting account (issue #2721).
-- Spec: docs/product-specs/api-authorization-loan-submission.md.
--
-- An email session (Fordefi `originator` group, #2709) has no address: its token
-- `sub` is the account id. `originator` stays the submitter's wallet address and is
-- NULL for an email-session submission; `originator_account_id` holds the account
-- and decides resubmit ownership. Rows written before this migration keep
-- `originator_account_id` NULL and stay owned by their address.
--
-- Backfill: rows an email session already wrote (originator = an account id) move
-- that id to originator_account_id and clear originator, so the public
-- GET /v1/loan-book/submissions no longer serves account ids.
--
-- Rollback: run in ONE transaction, together with rolling back the application
-- images (old images do not know originator_account_id):
--   UPDATE submitted_loans SET originator = originator_account_id::text
--    WHERE originator IS NULL;
--   ALTER TABLE submitted_loans ALTER COLUMN originator SET NOT NULL;
--   ALTER TABLE submitted_loans DROP COLUMN originator_account_id;
--   DELETE FROM _sqlx_migrations WHERE version = 20261212000001;

ALTER TABLE submitted_loans
    ADD COLUMN originator_account_id UUID REFERENCES accounts(id),
    ALTER COLUMN originator DROP NOT NULL;

UPDATE submitted_loans s
   SET originator_account_id = a.id, originator = NULL
  FROM accounts a
 WHERE s.originator = a.id::text;
