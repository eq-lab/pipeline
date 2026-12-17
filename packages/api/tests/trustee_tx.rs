// spec: GitHub issue #2843
use pipeline_api::routes::trustee_transactions::normalize_hash;
use pipeline_api::trustee_tx::{decode, ContractKind, StellarTxChain};
use stellar_xdr::curr::{
    BumpSequenceOp, ContractId, Hash, HostFunction, InvokeContractArgs, InvokeHostFunctionOp,
    Limits, Memo, MuxedAccount, Operation, OperationBody, Preconditions, ScAddress, ScSymbol,
    ScVal, ScVec, SequenceNumber, Transaction, TransactionEnvelope, TransactionExt,
    TransactionV1Envelope, Uint256, VecM, WriteXdr,
};

const PASSPHRASE: &str = "Test SDF Network ; September 2015";
const FIXTURE_XDR: &str = "AAAAAgAAAADqSmxj4pxSCr71UHsTLsX5lUd2rr6+e5JCHuppFEbSLAAAAGQAAAAAAAAAKgAAAAEAAAAAAAAAAAAAAABpQX7gAAAAAAAAAAEAAAAAAAAAGAAAAAAAAAABAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEAAAAHZXhlY3V0ZQAAAAAEAAAAEgAAAAECAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgAAAA8AAAAIZGlzYnVyc2UAAAAQAAAAAQAAAAQAAAADAAAABwAAAAoAAAAAAAAAAAAAAABZaC8AAAAABQAAAABpQKEAAAAADQAAACCrq6urq6urq6urq6urq6urq6urq6urq6urq6urq6urqwAAABIAAAAAAAAAAOpKbGPinFIKvvVQexMuxfmVR3auvr57kkIe6mkURtIsAAAAAAAAAAAAAAAA";
const FIXTURE_SDK_HASH: &str = "c19831e91bb323b81ce4bd6778ab2b2f317a55a2a04e46bd5b0cc9895eacda95";

fn contract(byte: u8) -> String {
    stellar_strkey::Contract([byte; 32]).to_string().to_string()
}

fn chain() -> StellarTxChain {
    StellarTxChain {
        network_passphrase: PASSPHRASE.to_owned(),
        contracts: vec![
            (ContractKind::AccessManager, contract(1)),
            (ContractKind::Minter, contract(2)),
            (ContractKind::LoanRegistry, contract(3)),
            (ContractKind::SecurityRegistry, contract(4)),
            (ContractKind::DealTokenFactory, contract(5)),
        ],
    }
}

fn address(byte: u8) -> ScAddress {
    ScAddress::Contract(ContractId(Hash([byte; 32])))
}

fn sym(s: &str) -> ScSymbol {
    ScSymbol(s.try_into().unwrap())
}

fn invoke(byte: u8, function: &str, args: Vec<ScVal>) -> Operation {
    Operation {
        source_account: None,
        body: OperationBody::InvokeHostFunction(InvokeHostFunctionOp {
            host_function: HostFunction::InvokeContract(InvokeContractArgs {
                contract_address: address(byte),
                function_name: sym(function),
                args: args.try_into().unwrap(),
            }),
            auth: VecM::default(),
        }),
    }
}

fn envelope(ops: Vec<Operation>) -> String {
    TransactionEnvelope::Tx(TransactionV1Envelope {
        tx: Transaction {
            source_account: MuxedAccount::Ed25519(Uint256([9; 32])),
            fee: 100,
            seq_num: SequenceNumber(1),
            cond: Preconditions::None,
            memo: Memo::None,
            operations: ops.try_into().unwrap(),
            ext: TransactionExt::V0,
        },
        signatures: VecM::default(),
    })
    .to_xdr_base64(Limits::none())
    .unwrap()
}

fn relay(mode: &str, target: u8, function: &str, args: Vec<ScVal>) -> Operation {
    let mut am_args = vec![
        ScVal::Address(address(target)),
        ScVal::Symbol(sym(function)),
        ScVal::Vec(Some(ScVec(args.try_into().unwrap()))),
    ];
    if mode == "schedule" {
        am_args.push(ScVal::U64(0));
    }
    am_args.push(ScVal::Address(address(9)));
    invoke(1, mode, am_args)
}

const FUNCTIONS: &[(u8, &str, usize)] = &[
    (3, "draw_loan", 2),
    (3, "rollover", 3),
    (3, "update_mutable", 3),
    (3, "close_loan", 2),
    (3, "set_default", 1),
    (3, "cure", 1),
    (3, "amend_economics", 3),
    (3, "adjust_interest", 3),
    (3, "write_down", 2),
    (3, "close_defaulted", 2),
    (2, "record_wire_in", 5),
    (2, "repay", 6),
    (2, "record_income", 4),
    (2, "disburse", 4),
    (2, "reverse_repay", 3),
    (2, "settle_wire_out", 4),
    (2, "cancel_wire_out", 1),
    (2, "open_ramp", 3),
    (2, "close_ramp", 3),
    (2, "record_expense", 3),
    (2, "assign_wire_in", 2),
    (2, "return_wire_in", 2),
    (4, "set_terms", 2),
    (4, "resolve_flag", 4),
    (4, "release_with_consent", 2),
    (4, "set_inspectors", 1),
    (4, "revalue", 4),
    (4, "record_extension_consent", 3),
    (4, "check_coverage", 1),
    (4, "record_inspection", 3),
    (4, "register", 4),
    (4, "perfect", 3),
    (4, "handover", 4),
    (4, "attest", 2),
    (4, "add_doc", 4),
    (4, "release", 3),
    (4, "report_mandate_breach", 3),
    (4, "start_enforcement", 2),
    (4, "mark_enforced", 3),
    (5, "register_deal", 1),
];

#[test]
fn hash_matches_stellar_sdk_and_fixture_decodes_nested_disburse() {
    let d = decode(FIXTURE_XDR, &chain()).unwrap();
    assert_eq!(d.hash, FIXTURE_SDK_HASH);
    assert!(d.known);
    assert_eq!(d.call.function, "execute");
    assert_eq!(d.valid_until, Some(1_765_900_000));
    let target = d.target.unwrap();
    assert_eq!(target.contract_address, contract(2));
    assert_eq!(target.function, "disburse");
    assert_eq!(target.args["loan_id"], 7);
    assert_eq!(target.args["amount"], "1500000000");
    assert_eq!(target.args["ref_hash"], "ab".repeat(32));
    assert_eq!(
        d.description,
        format!(
            "Execute via AccessManager: Disburse a loan on Minter — loan_id 7, amount 1500000000, value_date 1765843200, ref_hash {}",
            "ab".repeat(32)
        )
    );
}

#[test]
fn every_function_is_described_direct_and_through_schedule_and_execute() {
    for &(byte, function, arity) in FUNCTIONS {
        let args: Vec<ScVal> = (0..arity).map(|_| ScVal::U32(1)).collect();
        let direct = decode(
            &envelope(vec![invoke(byte, function, args.clone())]),
            &chain(),
        )
        .unwrap();
        assert!(direct.known, "{function}");
        assert_eq!(
            direct.call.args.as_object().unwrap().len(),
            arity,
            "{function}"
        );
        assert!(direct.target.is_none());
        for mode in ["schedule", "execute"] {
            let d = decode(
                &envelope(vec![relay(mode, byte, function, args.clone())]),
                &chain(),
            )
            .unwrap();
            assert!(d.known, "{mode} {function}");
            let t = d.target.unwrap();
            assert_eq!(t.function, function);
            assert_eq!(t.args.as_object().unwrap().len(), arity);
            assert!(
                d.description.contains(&direct.description),
                "{}",
                d.description
            );
        }
    }
}

#[test]
fn schedule_names_and_shows_its_when_argument() {
    let schedule = |when: u64| {
        let mut op = relay("schedule", 3, "cure", vec![ScVal::U32(1)]);
        if let stellar_xdr::curr::OperationBody::InvokeHostFunction(h) = &mut op.body {
            if let stellar_xdr::curr::HostFunction::InvokeContract(c) = &mut h.host_function {
                let mut a = c.args.to_vec();
                a[3] = ScVal::U64(when);
                c.args = a.try_into().unwrap();
            }
        }
        decode(&envelope(vec![op]), &chain()).unwrap()
    };
    let earliest = schedule(0);
    assert_eq!(
        earliest.call.args["when"],
        "earliest (after the council delay)"
    );
    assert!(earliest
        .description
        .ends_with("when earliest (after the council delay)"));
    let dated = schedule(1_765_843_200);
    assert_eq!(dated.call.args["when"], "2025-12-16 00:00 UTC");
    assert!(dated.description.ends_with("when 2025-12-16 00:00 UTC"));
}

#[test]
fn unknown_contract_arity_or_target_is_not_described() {
    let one = || vec![ScVal::U32(1)];
    let cases = [
        envelope(vec![invoke(7, "cure", one())]),
        envelope(vec![invoke(2, "cure", one())]),
        envelope(vec![invoke(3, "cure", vec![])]),
        envelope(vec![relay("execute", 7, "cure", one())]),
        envelope(vec![relay("execute", 2, "cure", one())]),
        envelope(vec![relay("execute", 1, "execute", one())]),
    ];
    for xdr in cases {
        let d = decode(&xdr, &chain()).unwrap();
        assert!(!d.known, "{}", d.description);
        assert!(
            d.description.contains("Unrecognised call"),
            "{}",
            d.description
        );
    }
}

#[test]
fn multi_op_non_invoke_and_garbage_are_rejected() {
    let cure = || invoke(3, "cure", vec![ScVal::U32(1)]);
    let bump = Operation {
        source_account: None,
        body: OperationBody::BumpSequence(BumpSequenceOp {
            bump_to: SequenceNumber(2),
        }),
    };
    assert!(decode(&envelope(vec![cure(), cure()]), &chain())
        .unwrap_err()
        .contains("exactly one operation"));
    assert!(decode(&envelope(vec![bump]), &chain())
        .unwrap_err()
        .contains("InvokeHostFunction"));
    assert!(decode("not xdr", &chain()).is_err());
}

#[test]
fn hash_search_is_trimmed_and_case_insensitive() {
    let upper = format!("  {}  ", FIXTURE_SDK_HASH.to_uppercase());
    assert_eq!(normalize_hash(&upper).unwrap(), FIXTURE_SDK_HASH);
    assert!(normalize_hash("abc").is_err());
}
