// spec: docs/product-specs/trustee-actions-security.md
// spec: docs/product-specs/trustee-actions-cash.md
use std::time::Duration;

use chrono::Utc;
use mockito::{Matcher, Server};
use pipeline_worker::indexer::stellar::rpc::StellarRpc;
use pipeline_worker::trustee_actions::{ActionBuilder, BuildError, SorobanBuilder};
use serde_json::{json, Value};
use shared::trustee_actions::TrusteeAction;
use stellar_strkey::{ed25519::PublicKey as Ed25519Pub, Contract};
use stellar_xdr::curr::{
    AccountEntry, AccountEntryExt, AccountId, Hash, LedgerEntryData, LedgerFootprint, LedgerKey,
    LedgerKeyAccount, Limits, OperationBody, PublicKey, ReadXdr, ScAddress, ScVal, SequenceNumber,
    SorobanResources, SorobanTransactionData, SorobanTransactionDataExt, Thresholds,
    TransactionEnvelope, TransactionExt, Uint256, VecM, WriteXdr,
};
use uuid::Uuid;

const VAULT: &str = "GA3D5KRYM6CB7OWQ6TWYRR3Z4T7GNZLKERYNZGGA5SOAOPIFY6YQHES5";
const INSPECTOR: &str = "GDH66JAF6T5MD45GUGR7T7ITDRDX3Z5OMISPQZKK6LHJ3CW3VPC53KIU";
const HASH: &str = "ab00000000000000000000000000000000000000000000000000000000000000";
const INSTRUCTIONS: u32 = 1_000_000;
const AM: u8 = 1;
const REGISTRY: u8 = 2;
const MINTER: u8 = 4;

fn contract(n: u8) -> Contract {
    Contract([n; 32])
}

fn b64(x: &impl WriteXdr) -> String {
    x.to_xdr_base64(Limits::none()).unwrap()
}

fn footprint() -> LedgerFootprint {
    let key = LedgerKey::Account(LedgerKeyAccount {
        account_id: AccountId(PublicKey::PublicKeyTypeEd25519(Uint256([9; 32]))),
    });
    LedgerFootprint {
        read_only: VecM::default(),
        read_write: vec![key].try_into().unwrap(),
    }
}

fn action(action_type: &str, params: Value) -> TrusteeAction {
    let now = Utc::now();
    TrusteeAction {
        id: Uuid::new_v4(),
        chain_id: 1,
        action_type: action_type.into(),
        params,
        role: "risk_council".into(),
        vault_id: Uuid::new_v4().to_string(),
        vault_address: VAULT.into(),
        created_by: Uuid::new_v4(),
        idempotency_key: "k".into(),
        fordefi_tx_id: None,
        status: "creating".into(),
        tx_hash: None,
        error: None,
        valid_until: None,
        rebuild_of: None,
        created_at: now,
        updated_at: now,
    }
}

fn cases() -> Vec<(TrusteeAction, u8, &'static str, usize, Option<ScVal>)> {
    let inspection = json!({ "record_id": 7, "inspection": {
        "inspector": INSPECTOR, "kind": "StockCount", "inspected_at": 1_700_000_000u64,
        "region": "Rotterdam", "site_hash": HASH, "quantity": "12.5", "grade": "0",
        "certificate_hash": HASH, "certificate_no": "C-1" } });
    let terms = json!({ "advance_ratio_bps": 6000, "margin_call_ratio_bps": 7000,
        "cure_period": 86400, "price_stale_after": 0,
        "payment_term": "Lc", "grace_period": 0, "default_rate": 0,
        "attestation_interval": 0, "inspection_interval": 0, "tolerance_bps": 200,
        "grade_tolerance_bps": 200 });
    let repayment = json!({ "equity_distributed": "0", "mgmt_fee": "0", "oet_alloc": "0",
        "offtaker_received": "0", "perf_fee": "0", "senior_interest": "20",
        "senior_principal_repaid": "500" });
    let money = json!({ "amount": "100", "value_date": 1_700_000_000u64, "ref_hash": HASH });
    let with = |extra: Value| {
        let mut p = money.clone();
        p.as_object_mut()
            .unwrap()
            .extend(extra.as_object().unwrap().clone());
        p
    };
    vec![
        (
            action("record_inspection", inspection),
            REGISTRY,
            "record_inspection",
            3,
            Some(ScVal::U32(7)),
        ),
        (
            action(
                "resolve_flag",
                json!({ "mode": "schedule", "record_id": 3, "inspection_id": 9,
                "outcome": "Accepted", "reason_hash": HASH }),
            ),
            REGISTRY,
            "schedule",
            5,
            Some(ScVal::U32(3)),
        ),
        (
            action(
                "release_with_consent",
                json!({ "mode": "execute", "record_id": 3, "consent_hash": HASH }),
            ),
            REGISTRY,
            "execute",
            4,
            Some(ScVal::U32(3)),
        ),
        (
            action(
                "set_inspectors",
                json!({ "mode": "execute", "inspectors": [INSPECTOR] }),
            ),
            REGISTRY,
            "execute",
            4,
            None,
        ),
        (
            action(
                "set_terms",
                json!({ "mode": "schedule", "loan_id": 1, "terms": terms }),
            ),
            REGISTRY,
            "schedule",
            5,
            Some(ScVal::U32(1)),
        ),
        (
            action(
                "revalue",
                json!({ "record_id": 3, "value_per_unit": "410.25",
                "benchmark": "LME_CU", "report_hash": HASH }),
            ),
            REGISTRY,
            "execute",
            4,
            Some(ScVal::U32(3)),
        ),
        (
            action(
                "record_extension_consent",
                json!({ "loan_id": 1, "new_maturity": 1_800_000_000u64,
                "consent_hash": HASH }),
            ),
            REGISTRY,
            "execute",
            4,
            Some(ScVal::U32(1)),
        ),
        (
            action("check_coverage", json!({ "loan_id": 1 })),
            REGISTRY,
            "check_coverage",
            1,
            Some(ScVal::U32(1)),
        ),
        (
            action("record_wire_in", with(json!({ "receiver": INSPECTOR }))),
            MINTER,
            "record_wire_in",
            5,
            None,
        ),
        (
            action(
                "repay",
                json!({ "loan_id": 6, "repayment": repayment, "value_date": 1,
                "ref_hash": HASH, "sale_id": 0 }),
            ),
            MINTER,
            "repay",
            6,
            Some(ScVal::U32(6)),
        ),
        (
            action("record_income", money.clone()),
            MINTER,
            "record_income",
            4,
            None,
        ),
        (
            action("disburse", with(json!({ "loan_id": 5 }))),
            MINTER,
            "execute",
            4,
            Some(ScVal::U32(5)),
        ),
        (
            action(
                "open_ramp",
                json!({ "direction": "UsdcToBank", "amount": "100", "ref_hash": HASH }),
            ),
            MINTER,
            "execute",
            4,
            None,
        ),
        (
            action(
                "close_ramp",
                json!({ "id": 2, "received": "0", "ref_hash": HASH }),
            ),
            MINTER,
            "execute",
            4,
            Some(ScVal::U32(2)),
        ),
        (
            action(
                "record_expense",
                json!({ "delta": "100", "value_date": 1, "ref_hash": HASH }),
            ),
            MINTER,
            "execute",
            4,
            None,
        ),
        (
            action("assign_wire_in", json!({ "id": 8, "receiver": INSPECTOR })),
            MINTER,
            "execute",
            4,
            Some(ScVal::U32(8)),
        ),
        (
            action("return_wire_in", json!({ "id": 8, "ref_hash": HASH })),
            MINTER,
            "execute",
            4,
            Some(ScVal::U32(8)),
        ),
        (
            action("settle_wire_out", with(json!({ "id": 11 }))),
            MINTER,
            "execute",
            4,
            Some(ScVal::U32(11)),
        ),
        (
            action("cancel_wire_out", json!({ "id": 11 })),
            MINTER,
            "execute",
            4,
            Some(ScVal::U32(11)),
        ),
    ]
}

#[tokio::test(flavor = "multi_thread")]
async fn each_call_is_built_against_the_current_signature_with_the_simulated_footprint() {
    let mut server = Server::new_async().await;
    let account = LedgerEntryData::Account(AccountEntry {
        account_id: AccountId(PublicKey::PublicKeyTypeEd25519(Uint256([9; 32]))),
        balance: 1,
        seq_num: SequenceNumber(41),
        num_sub_entries: 0,
        inflation_dest: None,
        flags: 0,
        home_domain: stellar_xdr::curr::String32::default(),
        thresholds: Thresholds([1, 0, 0, 0]),
        signers: VecM::default(),
        ext: AccountEntryExt::V0,
    });
    let data = SorobanTransactionData {
        ext: SorobanTransactionDataExt::V0,
        resources: SorobanResources {
            footprint: footprint(),
            instructions: INSTRUCTIONS,
            disk_read_bytes: 100,
            write_bytes: 100,
        },
        resource_fee: 1000,
    };
    let mut rpc = |method: &str, result: Value| {
        server
            .mock("POST", "/")
            .match_body(Matcher::PartialJson(json!({ "method": method })))
            .with_body(json!({ "jsonrpc": "2.0", "id": 1, "result": result }).to_string())
            .create()
    };
    let _ledger = rpc(
        "getLedgerEntries",
        json!({ "entries": [{ "xdr": b64(&account) }] }),
    );
    let _sim = rpc(
        "simulateTransaction",
        json!({ "latestLedger": 1, "transactionData": b64(&data), "minResourceFee": "1000",
            "results": [{ "xdr": b64(&ScVal::Void), "auth": [] }] }),
    );
    let builder = |minter: Option<Contract>| SorobanBuilder {
        rpc: StellarRpc::new(&server.url()),
        access_manager: contract(AM),
        loan_registry: contract(3),
        security_registry: Some(contract(REGISTRY)),
        deal_token_factory: None,
        minter,
        max_time: Duration::from_secs(3600),
    };
    let configured = builder(Some(contract(MINTER)));
    let vault = shared_vault(&Ed25519Pub::from_string(VAULT).unwrap());

    for (a, target, function, arg_count, first) in cases() {
        let Ok(built) = configured.build(&a).await else {
            panic!("{} was not built", a.action_type)
        };
        let TransactionEnvelope::Tx(env) =
            TransactionEnvelope::from_xdr_base64(&built.xdr, Limits::none()).unwrap()
        else {
            panic!("v1 envelope")
        };
        let OperationBody::InvokeHostFunction(op) = &env.tx.operations[0].body else {
            panic!("invoke")
        };
        let stellar_xdr::curr::HostFunction::InvokeContract(call) = &op.host_function else {
            panic!("contract call")
        };
        let t = &a.action_type;
        let routed = function == "execute" || function == "schedule";
        let address = |n: u8| ScAddress::Contract(stellar_xdr::curr::ContractId(Hash([n; 32])));
        assert_eq!(
            call.contract_address,
            address(if routed { AM } else { target }),
            "{t}"
        );
        assert_eq!(call.function_name.to_string(), function, "{t}");
        assert_eq!(call.args.len(), arg_count, "{t}");
        let TransactionExt::V1(sent) = &env.tx.ext else {
            panic!("soroban data")
        };
        assert_eq!(sent.resources.footprint, footprint());
        assert_eq!(sent.resources.instructions, INSTRUCTIONS * 120 / 100);
        let first_inner = if routed {
            let ScVal::Vec(Some(inner)) = &call.args[2] else {
                panic!("args vec")
            };
            assert_eq!(call.args[0], ScVal::Address(address(target)), "{t}");
            assert_eq!(
                call.args[1],
                ScVal::Symbol(t.as_str().try_into().unwrap()),
                "{t}"
            );
            if t == "resolve_flag" {
                assert_eq!(inner.len(), 4);
                assert_eq!(inner[1], ScVal::U32(9));
            }
            assert_eq!(call.args[arg_count - 1], vault, "{t}");
            inner.first().cloned()
        } else if function == "check_coverage" {
            call.args.first().cloned()
        } else {
            assert_eq!(call.args[0], vault, "{t}");
            call.args.get(1).cloned()
        };
        if let Some(first) = first {
            assert_eq!(first_inner, Some(first), "{t}");
        }
    }

    let refused = configured
        .build(&action("approve_inspection", json!({ "inspection_id": 1 })))
        .await;
    assert!(matches!(refused, Err(BuildError::Refused(_))));
    let no_minter = builder(None)
        .build(&action("cancel_wire_out", json!({ "id": 1 })))
        .await;
    assert!(matches!(no_minter, Err(BuildError::Refused(_))));
}

fn shared_vault(vault: &Ed25519Pub) -> ScVal {
    ScVal::Address(ScAddress::Account(AccountId(
        PublicKey::PublicKeyTypeEd25519(Uint256(vault.0)),
    )))
}
