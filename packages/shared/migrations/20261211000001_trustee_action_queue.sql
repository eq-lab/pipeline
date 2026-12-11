-- Trustee actions: per-vault queue, cash-book serialization and rebuild (#2614). spec: docs/product-specs/trustee-actions.md
ALTER TABLE trustee_actions DROP CONSTRAINT trustee_actions_status_check;
ALTER TABLE trustee_actions ADD CONSTRAINT trustee_actions_status_check
    CHECK (status IN ('queued', 'creating', 'waiting_approval', 'signed', 'submitted',
                      'done', 'failed', 'expired', 'rejected', 'rebuild_needed'));

ALTER TABLE trustee_actions ADD COLUMN rebuild_of UUID UNIQUE REFERENCES trustee_actions (id);

-- `queued` no longer holds the vault: any number wait, one is in Fordefi.
DROP INDEX trustee_actions_one_open_per_vault;
CREATE UNIQUE INDEX trustee_actions_one_dispatched_per_vault ON trustee_actions (vault_id)
    WHERE status IN ('creating', 'waiting_approval', 'signed', 'submitted');

-- Minter calls that allocate NextEntryId -> CashEntry(n): one in Fordefi per chain, across all vaults.
-- close_ramp counts whether or not it books a loss (the loss depends on the ramp on chain).
CREATE UNIQUE INDEX trustee_actions_one_dispatched_cash_book ON trustee_actions (chain_id)
    WHERE status IN ('creating', 'waiting_approval', 'signed', 'submitted')
      AND type IN ('disburse', 'record_expense', 'close_ramp', 'record_income',
                   'reverse_disburse', 'record_correction');
