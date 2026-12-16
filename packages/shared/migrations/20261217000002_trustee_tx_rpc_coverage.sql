ALTER TABLE trustee_transactions
    ADD COLUMN rpc_covered_from TIMESTAMPTZ,
    ADD COLUMN rpc_covered_to   TIMESTAMPTZ;
