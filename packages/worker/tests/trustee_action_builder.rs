// spec: docs/product-specs/trustee-actions.md#risk-council
use std::time::Duration;

use base64::{engine::general_purpose::STANDARD, Engine};
use chrono::Utc;
use pipeline_worker::indexer::stellar::rpc::StellarRpc;
use pipeline_worker::trustee_actions::{ActionBuilder, BuildError, SorobanBuilder};
use serde_json::{json, Value};
use shared::trustee_actions::TrusteeAction;
use stellar_strkey::{ed25519::PublicKey as Ed25519Pub, Contract};
use stellar_xdr::curr::{
    AccountEntry, AccountEntryExt, AccountId, ContractDataDurability, ContractId, Hash,
    HostFunction, Int128Parts, LedgerEntryData, LedgerFootprint, LedgerKey, LedgerKeyContractData,
    Limits, OperationBody, PublicKey, ReadXdr, ScAddress, ScBytes, ScSymbol, ScVal, ScVec,
    SequenceNumber, SorobanResources, SorobanTransactionData, SorobanTransactionDataExt, String32,
    Thresholds, TransactionEnvelope, TransactionExt, UInt128Parts, Uint256, WriteXdr,
};
use uuid::Uuid;

const VAULT: [u8; 32] = [7; 32];
const AM: [u8; 32] = [1; 32];
const REGISTRY: [u8; 32] = [2; 32];
const SEQ: i64 = 41;

fn b64(v: &impl WriteXdr) -> String {
    STANDARD.encode(v.to_xdr(Limits::none()).unwrap())
}

fn footprint() -> LedgerFootprint {
    let key = |n: u8| {
        LedgerKey::ContractData(LedgerKeyContractData {
            contract: ScAddress::Contract(ContractId(Hash([n; 32]))),
            key: ScVal::U32(u32::from(n)),
            durability: ContractDataDurability::Persistent,
        })
    };
    LedgerFootprint {
        read_only: vec![key(1)].try_into().unwrap(),
        read_write: vec![key(2), key(3)].try_into().unwrap(),
    }
}

async fn rpc() -> mockito::ServerGuard {
    let mut s = mockito::Server::new_async().await;
    let account = LedgerEntryData::Account(AccountEntry {
        account_id: AccountId(PublicKey::PublicKeyTypeEd25519(Uint256(VAULT))),
        balance: 100_000_000,
        seq_num: SequenceNumber(SEQ),
        num_sub_entries: 0,
        inflation_dest: None,
        flags: 0,
        home_domain: String32::default(),
        thresholds: Thresholds([1, 0, 0, 0]),
        signers: vec![].try_into().unwrap(),
        ext: AccountEntryExt::V0,
    });
    let data = SorobanTransactionData {
        ext: SorobanTransactionDataExt::V0,
        resources: SorobanResources {
            footprint: footprint(),
            instructions: 1000,
            disk_read_bytes: 100,
            write_bytes: 10,
        },
        resource_fee: 500,
    };
    let reply = |result: Value| json!({ "jsonrpc": "2.0", "id": 1, "result": result }).to_string();
    s.mock("POST", "/")
        .match_body(mockito::Matcher::PartialJson(
            json!({ "method": "getLedgerEntries" }),
        ))
        .with_body(reply(
            json!({ "entries": [{ "xdr": b64(&account) }], "latestLedger": 1 }),
        ))
        .create_async()
        .await;
    s.mock("POST", "/")
        .match_body(mockito::Matcher::PartialJson(
            json!({ "method": "simulateTransaction" }),
        ))
        .with_body(reply(json!({
            "latestLedger": 1,
            "transactionData": b64(&data),
            "minResourceFee": "500",
            "results": [{ "xdr": b64(&ScVal::Void), "auth": [] }],
        })))
        .create_async()
        .await;
    s
}

fn action(action_type: &str, params: Value) -> TrusteeAction {
    TrusteeAction {
        id: Uuid::new_v4(),
        chain_id: 1,
        action_type: action_type.into(),
        params,
        role: "risk_council".into(),
        vault_id: Uuid::new_v4().to_string(),
        vault_address: Ed25519Pub(VAULT).to_string().as_str().into(),
        created_by: Uuid::new_v4(),
        idempotency_key: "k".into(),
        fordefi_tx_id: None,
        status: "creating".into(),
        tx_hash: None,
        error: None,
        valid_until: None,
        rebuild_of: None,
        created_at: Utc::now(),
        updated_at: Utc::now(),
    }
}

fn sym(s: &str) -> ScVal {
    ScVal::Symbol(ScSymbol(s.try_into().unwrap()))
}

fn vec(v: Vec<ScVal>) -> ScVal {
    ScVal::Vec(Some(ScVec(v.try_into().unwrap())))
}

async fn build(
    server: &mockito::ServerGuard,
    a: &TrusteeAction,
) -> Result<(String, Vec<ScVal>, SorobanTransactionData), String> {
    let builder = SorobanBuilder {
        rpc: StellarRpc::new(&server.url()),
        access_manager: Contract(AM),
        loan_registry: Contract(REGISTRY),
        security_registry: None,
        deal_token_factory: None,
        minter: None,
        max_time: Duration::from_secs(3600),
    };
    let built = builder.build(a).await.map_err(|e| match e {
        BuildError::Refused(r) => r,
        BuildError::Unavailable(e) => format!("unavailable: {e:#}"),
    })?;
    let TransactionEnvelope::Tx(env) =
        TransactionEnvelope::from_xdr_base64(&built.xdr, Limits::none()).unwrap()
    else {
        panic!("v1 envelope")
    };
    assert_eq!(env.tx.seq_num.0, SEQ + 1);
    let TransactionExt::V1(data) = env.tx.ext else {
        panic!("soroban data")
    };
    let OperationBody::InvokeHostFunction(op) = &env.tx.operations[0].body else {
        panic!("invoke")
    };
    let HostFunction::InvokeContract(inv) = &op.host_function else {
        panic!("invoke contract")
    };
    assert_eq!(
        inv.contract_address,
        ScAddress::Contract(ContractId(Hash(AM)))
    );
    Ok((inv.function_name.0.to_string(), inv.args.to_vec(), data))
}

#[tokio::test]
async fn each_risk_council_call_builds_the_relayed_arguments_with_the_simulated_footprint() {
    let server = rpc().await;
    let hash = "ab".repeat(32);
    let cases: Vec<(&str, Value, Vec<ScVal>)> = vec![
        ("set_default", json!({ "loan_id": 7 }), vec![ScVal::U32(7)]),
        ("cure", json!({ "loan_id": 7 }), vec![ScVal::U32(7)]),
        (
            "amend_economics",
            json!({ "loan_id": 7, "rate_bps": 1450, "maturity": 1_900_000_000u64 }),
            vec![
                ScVal::U32(7),
                ScVal::U32(145_000),
                ScVal::U64(1_900_000_000),
            ],
        ),
        (
            "adjust_interest",
            json!({ "loan_id": 7, "delta": "-5", "reason_hash": hash }),
            vec![
                ScVal::U32(7),
                ScVal::I128(Int128Parts {
                    hi: -1,
                    lo: u64::MAX - 4,
                }),
                ScVal::Bytes(ScBytes(vec![0xab; 32].try_into().unwrap())),
            ],
        ),
        (
            "write_down",
            json!({ "loan_id": 7, "amount": "18446744073709551616" }),
            vec![ScVal::U32(7), ScVal::U128(UInt128Parts { hi: 1, lo: 0 })],
        ),
        (
            "close_defaulted",
            json!({ "loan_id": 7, "reason": "OtherWriteDown" }),
            vec![ScVal::U32(7), vec(vec![sym("OtherWriteDown")])],
        ),
    ];
    let registry = ScVal::Address(ScAddress::Contract(ContractId(Hash(REGISTRY))));
    let vault = ScVal::Address(ScAddress::Account(AccountId(
        PublicKey::PublicKeyTypeEd25519(Uint256(VAULT)),
    )));
    for (fn_name, params, inner) in cases {
        for mode in ["execute", "schedule"] {
            let mut p = params.clone();
            p["mode"] = mode.into();
            let (am_fn, args, data) = build(&server, &action(fn_name, p)).await.unwrap();
            let mut expected = vec![registry.clone(), sym(fn_name), vec(inner.clone())];
            if mode == "schedule" {
                expected.push(ScVal::U64(0));
            }
            expected.push(vault.clone());
            assert_eq!(am_fn, mode, "{fn_name}");
            assert_eq!(args, expected, "{fn_name} {mode}");
            assert_eq!(data.resources.footprint, footprint(), "{fn_name} {mode}");
            assert_eq!(data.resources.instructions, 1200);
            assert_eq!(data.resource_fee, 750);
        }
    }
}

#[test]
fn reverse_repay_relays_to_the_minter_through_execute_or_schedule_with_the_derived_ref_hash() {
    const MINTER: [u8; 32] = [5; 32];
    let builder = SorobanBuilder {
        rpc: StellarRpc::new("http://unused"),
        access_manager: Contract(AM),
        loan_registry: Contract(REGISTRY),
        security_registry: None,
        deal_token_factory: None,
        minter: Some(Contract(MINTER)),
        max_time: Duration::from_secs(3600),
    };
    let hash = shared::cash_actions::reverse_repay_ref_hash(&Contract(MINTER).to_string(), 7, 2);
    let hash_bytes = ScVal::Bytes(ScBytes(hex::decode(&hash).unwrap().try_into().unwrap()));
    let vault = ScVal::Address(ScAddress::Account(AccountId(
        PublicKey::PublicKeyTypeEd25519(Uint256(VAULT)),
    )));
    for mode in ["execute", "schedule"] {
        let p = json!({ "mode": mode, "loan_id": 7, "repayment_id": 2, "ref_hash": hash });
        let (contract, function, args) = builder
            .invocation(&action("reverse_repay", p), &Ed25519Pub(VAULT))
            .unwrap();
        let mut expected = vec![
            ScVal::Address(ScAddress::Contract(ContractId(Hash(MINTER)))),
            sym("reverse_repay"),
            vec(vec![ScVal::U32(7), ScVal::U32(2), hash_bytes.clone()]),
        ];
        if mode == "schedule" {
            expected.push(ScVal::U64(0));
        }
        expected.push(vault.clone());
        assert_eq!((contract, function), (Contract(AM), mode));
        assert_eq!(args, expected, "{mode}");
    }
    let other = json!({ "mode": "execute", "loan_id": 7, "repayment_id": 3, "ref_hash": hash });
    let err = builder
        .invocation(&action("reverse_repay", other), &Ed25519Pub(VAULT))
        .unwrap_err();
    assert!(err.contains("ref_hash"), "{err}");
}

#[tokio::test]
async fn bad_params_are_refused_before_any_rpc_call() {
    let server = mockito::Server::new_async().await;
    for (t, p) in [
        ("set_default", json!({ "loan_id": 7 })),
        ("cure", json!({ "mode": "cancel", "loan_id": 7 })),
        (
            "amend_economics",
            json!({ "mode": "execute", "loan_id": 7, "rate_bps": 0, "maturity": 1 }),
        ),
        (
            "adjust_interest",
            json!({ "mode": "execute", "loan_id": 7, "delta": "0", "reason_hash": "ab".repeat(32) }),
        ),
        (
            "adjust_interest",
            json!({ "mode": "execute", "loan_id": 7, "delta": "1", "reason_hash": "AB".repeat(32) }),
        ),
        (
            "write_down",
            json!({ "mode": "execute", "loan_id": 7, "amount": "-1" }),
        ),
        (
            "close_defaulted",
            json!({ "mode": "execute", "loan_id": 7, "reason": "Other" }),
        ),
        (
            "set_default",
            json!({ "mode": "execute", "loan_id": 7, "amount": "1" }),
        ),
    ] {
        let err = build(&server, &action(t, p.clone())).await.unwrap_err();
        assert!(!err.starts_with("unavailable"), "{t} {p}: {err}");
    }
}
