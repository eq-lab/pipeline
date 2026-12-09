// spec: docs/product-specs/trustee-actions-security.md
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

fn cases() -> Vec<(TrusteeAction, &'static str, usize)> {
    let inspection = json!({ "record_id": 7, "inspection": {
        "inspector": INSPECTOR, "kind": "StockCount", "inspected_at": 1_700_000_000u64,
        "region": "Rotterdam", "site_hash": HASH, "quantity": "12.5", "grade": "0",
        "certificate_hash": HASH, "certificate_no": "C-1" } });
    let terms = json!({ "advance_ratio_bps": 6000, "margin_call_ratio_bps": 7000,
        "default_ratio_bps": 8000, "cure_period": 86400, "price_stale_after": 0,
        "payment_term": "Lc", "grace_period": 0, "default_rate": 0, "originator_fee_rate": 0,
        "attestation_interval": 0, "inspection_interval": 0, "tolerance_bps": 200,
        "grade_tolerance_bps": 200 });
    vec![
        (
            action("record_inspection", inspection),
            "record_inspection",
            3,
        ),
        (
            action(
                "resolve_flag",
                json!({ "mode": "schedule", "record_id": 3, "inspection_id": 9,
                "outcome": "Accepted", "reason_hash": HASH }),
            ),
            "schedule",
            5,
        ),
        (
            action(
                "release_with_consent",
                json!({ "mode": "execute", "record_id": 3, "consent_hash": HASH }),
            ),
            "execute",
            4,
        ),
        (
            action(
                "set_inspectors",
                json!({ "mode": "execute", "inspectors": [INSPECTOR] }),
            ),
            "execute",
            4,
        ),
        (
            action(
                "set_terms",
                json!({ "mode": "schedule", "loan_id": 1, "terms": terms }),
            ),
            "schedule",
            5,
        ),
        (
            action(
                "revalue",
                json!({ "record_id": 3, "value_per_unit": "410.25",
                "benchmark": "LME_CU", "report_hash": HASH }),
            ),
            "execute",
            4,
        ),
        (
            action(
                "record_extension_consent",
                json!({ "loan_id": 1, "new_maturity": 1_800_000_000u64,
                "consent_hash": HASH }),
            ),
            "execute",
            4,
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
    let (am, registry) = (contract(1), contract(2));
    let builder = SorobanBuilder {
        rpc: StellarRpc::new(&server.url()),
        access_manager: am,
        loan_registry: contract(3),
        security_registry: Some(registry),
        deal_token_factory: None,
        max_time: Duration::from_secs(3600),
    };
    let vault = Ed25519Pub::from_string(VAULT).unwrap();

    for (a, function, arg_count) in cases() {
        let Ok(built) = builder.build(&a).await else {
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
        let direct = a.action_type == "record_inspection";
        let target = if direct { &registry } else { &am };
        assert_eq!(
            call.contract_address,
            ScAddress::Contract(stellar_xdr::curr::ContractId(Hash(target.0)))
        );
        assert_eq!(call.function_name.to_string(), function);
        assert_eq!(call.args.len(), arg_count, "{}", a.action_type);
        let TransactionExt::V1(sent) = &env.tx.ext else {
            panic!("soroban data")
        };
        assert_eq!(sent.resources.footprint, footprint());
        assert_eq!(sent.resources.instructions, INSTRUCTIONS * 120 / 100);
        if direct {
            assert_eq!(call.args[0], shared_vault(&vault));
            assert_eq!(call.args[1], ScVal::U32(7));
        } else {
            let ScVal::Vec(Some(inner)) = &call.args[2] else {
                panic!("args vec")
            };
            if a.action_type == "resolve_flag" {
                assert_eq!(inner.len(), 4);
                assert_eq!(inner[1], ScVal::U32(9));
            }
            assert_eq!(call.args[arg_count - 1], shared_vault(&vault));
        }
    }

    let refused = builder
        .build(&action("approve_inspection", json!({ "inspection_id": 1 })))
        .await;
    assert!(matches!(refused, Err(BuildError::Refused(_))));
}

fn shared_vault(vault: &Ed25519Pub) -> ScVal {
    ScVal::Address(ScAddress::Account(AccountId(
        PublicKey::PublicKeyTypeEd25519(Uint256(vault.0)),
    )))
}
