-- Minter calls that allocate NextWireInId and NextRampId: one of each in Fordefi per chain, across all vaults (#2615). spec: docs/product-specs/trustee-actions-cash.md
CREATE UNIQUE INDEX trustee_actions_one_dispatched_wire_in ON trustee_actions (chain_id)
    WHERE status IN ('creating', 'waiting_approval', 'signed', 'submitted')
      AND type = 'record_wire_in';
CREATE UNIQUE INDEX trustee_actions_one_dispatched_ramp ON trustee_actions (chain_id)
    WHERE status IN ('creating', 'waiting_approval', 'signed', 'submitted')
      AND type = 'open_ramp';
