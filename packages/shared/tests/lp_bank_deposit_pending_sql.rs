// spec: docs/product-specs/trustee-attention-counts.md#data-model
use shared::lp_bank_deposit_repo::COUNT_PENDING_BANK_DEPOSITS_SQL;

fn flat(sql: &str) -> String {
    sql.split_whitespace().collect::<Vec<_>>().join(" ")
}

#[test]
fn pending_deposits_are_unminted_and_have_no_on_chain_wire_in() {
    let sql = flat(COUNT_PENDING_BANK_DEPOSITS_SQL);
    for needle in [
        "FROM lp_bank_deposits d",
        "NOT d.is_minted",
        "NOT EXISTS",
        "w.event_name = 'WireIn'",
    ] {
        assert!(sql.contains(needle), "missing `{needle}` in: {sql}");
    }
}

#[test]
fn any_wire_in_excludes_a_deposit_whether_escrowed_direct_or_returned() {
    let sql = flat(COUNT_PENDING_BANK_DEPOSITS_SQL);
    assert!(!sql.contains("WireInReturned"));
    assert!(!sql.contains("WireInAssigned"));
    assert!(!sql.contains("receiver"));
}

#[test]
fn the_ref_hash_match_uses_the_gin_containment_operator_without_decoding() {
    let sql = flat(COUNT_PENDING_BANK_DEPOSITS_SQL);
    assert!(sql.contains("w.params @> jsonb_build_object('ref_hash', encode(d.ref_hash, 'hex'))"));
    assert!(!sql.contains("decode("));
    assert!(!sql.contains("->>"));
}

#[test]
fn voided_deposits_are_not_pending_and_only_open_rows_can_be_voided() {
    use shared::lp_bank_deposit_repo::{PENDING_BANK_DEPOSITS_ALL_SQL, VOID_SQL};
    assert!(flat(COUNT_PENDING_BANK_DEPOSITS_SQL).contains("d.voided_at IS NULL"));
    assert!(flat(PENDING_BANK_DEPOSITS_ALL_SQL).contains("d.voided_at IS NULL"));
    assert!(flat(VOID_SQL).contains("NOT is_minted AND voided_at IS NULL"));
}

#[test]
fn a_void_reverses_the_deposit_credit_with_a_negative_wire_correction() {
    use shared::lp_ledger_repo::INSERT_VOID_CORRECTION_SQL;
    let sql = flat(INSERT_VOID_CORRECTION_SQL);
    assert!(
        sql.contains(
            "(lp_id, delta, reason, source, source_ref, dealing_date, recorded_by) \
             VALUES ($1, -$2, 'Correction', 'Wire', $3, now(), $4)"
        ),
        "the correction must negate the deposit amount and point at the deposit: {sql}"
    );
}

#[test]
fn a_deposit_whose_own_wire_in_is_on_chain_cannot_be_voided() {
    use shared::lp_bank_deposit_repo::VOID_SQL;
    let sql = flat(VOID_SQL);
    for needle in [
        "e.event_name IN ('WireIn', 'WireInReturned')",
        "e.params @> jsonb_build_object('ref_hash', encode(lp_bank_deposits.ref_hash, 'hex'))",
        "ORDER BY e.block_timestamp DESC, e.id DESC LIMIT 1 ) IS DISTINCT FROM 'WireIn'",
    ] {
        assert!(sql.contains(needle), "missing `{needle}` in: {sql}");
    }
}
