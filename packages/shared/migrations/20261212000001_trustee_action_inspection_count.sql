-- record_inspection allocates the registry's InspectionCount: one in Fordefi per chain, across all vaults (#2618). spec: docs/product-specs/trustee-actions.md
CREATE UNIQUE INDEX trustee_actions_one_dispatched_inspection ON trustee_actions (chain_id)
    WHERE status IN ('creating', 'waiting_approval', 'signed', 'submitted')
      AND type = 'record_inspection';
