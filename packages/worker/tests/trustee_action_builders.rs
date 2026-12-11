// spec: docs/product-specs/trustee-actions.md#calls
use std::sync::{Arc, Mutex};
use std::time::Duration;

use base64::{engine::general_purpose::STANDARD, Engine};
use pipeline_worker::indexer::stellar::rpc::StellarRpc;
use pipeline_worker::stellar::tx::{address_account, address_contract, symbol};
use pipeline_worker::trustee_actions::{ActionBuilder, BuildError, SorobanBuilder};
use serde_json::{json, Value};
use shared::fordefi::STELLAR_FEE_STROOPS;
use shared::trustee_actions::TrusteeAction;
use stellar_strkey::{ed25519::PublicKey as Ed25519Pub, Contract};
use stellar_xdr::curr::{
    AccountEntry, AccountEntryExt, AccountId, ContractDataDurability, ContractId, Hash,
    HostFunction, LedgerEntryData, LedgerFootprint, LedgerKey, LedgerKeyContractData, Limits,
    OperationBody, PublicKey, ReadXdr, ScAddress, ScBytes, ScMap, ScMapEntry, ScString, ScVal,
    ScVec, SequenceNumber, SorobanResources, SorobanTransactionData, SorobanTransactionDataExt,
    String32, Thresholds, TransactionEnvelope, TransactionExt, UInt128Parts, Uint256, VecM,
    WriteXdr,
};

const AM: [u8; 32] = [1; 32];
const REGISTRY: [u8; 32] = [2; 32];
const FACTORY: [u8; 32] = [3; 32];
const VAULT: [u8; 32] = [7; 32];

fn footprint() -> SorobanTransactionData {
    let key = |c: [u8; 32], k: &str| {
        LedgerKey::ContractData(LedgerKeyContractData {
            contract: ScAddress::Contract(ContractId(Hash(c))),
            key: symbol(k),
            durability: ContractDataDurability::Persistent,
        })
    };
    SorobanTransactionData {
        ext: SorobanTransactionDataExt::V0,
        resources: SorobanResources {
            footprint: LedgerFootprint {
                read_only: vec![key(AM, "Roles")].try_into().unwrap(),
                read_write: vec![key(REGISTRY, "NextLoanId")].try_into().unwrap(),
            },
            instructions: 1000,
            disk_read_bytes: 200,
            write_bytes: 100,
        },
        resource_fee: 0,
    }
}

fn b64<T: WriteXdr>(v: &T) -> String {
    STANDARD.encode(v.to_xdr(Limits::none()).unwrap())
}

fn account() -> LedgerEntryData {
    LedgerEntryData::Account(AccountEntry {
        account_id: AccountId(PublicKey::PublicKeyTypeEd25519(Uint256(VAULT))),
        balance: 0,
        seq_num: SequenceNumber(41),
        num_sub_entries: 0,
        inflation_dest: None,
        flags: 0,
        home_domain: String32::default(),
        thresholds: Thresholds([1, 0, 0, 0]),
        signers: VecM::default(),
        ext: AccountEntryExt::V0,
    })
}

async fn fake_rpc(simulated: Arc<Mutex<Vec<String>>>) -> mockito::ServerGuard {
    let mut server = mockito::Server::new_async().await;
    server
        .mock("POST", "/")
        .with_header("content-type", "application/json")
        .with_body_from_request(move |req| {
            let body: Value = serde_json::from_slice(req.body().unwrap()).unwrap();
            let result = match body["method"].as_str().unwrap() {
                "getLedgerEntries" => {
                    json!({ "latestLedger": 1, "entries": [{ "xdr": b64(&account()) }] })
                }
                "simulateTransaction" => {
                    simulated
                        .lock()
                        .unwrap()
                        .push(body["params"]["transaction"].as_str().unwrap().to_owned());
                    json!({
                        "latestLedger": 1,
                        "transactionData": b64(&footprint()),
                        "minResourceFee": "100",
                        "results": [{ "xdr": b64(&ScVal::Void), "auth": [] }],
                    })
                }
                m => panic!("unexpected method {m}"),
            };
            json!({ "jsonrpc": "2.0", "id": body["id"], "result": result })
                .to_string()
                .into_bytes()
        })
        .create_async()
        .await;
    server
}

fn action(action_type: &str, params: Value) -> TrusteeAction {
    TrusteeAction {
        id: uuid::Uuid::new_v4(),
        chain_id: 99,
        action_type: action_type.into(),
        params,
        role: "trustee".into(),
        vault_id: "v".into(),
        vault_address: Ed25519Pub(VAULT).to_string().as_str().to_owned(),
        created_by: uuid::Uuid::new_v4(),
        idempotency_key: "k".into(),
        fordefi_tx_id: None,
        status: "creating".into(),
        tx_hash: None,
        error: None,
        valid_until: None,
        rebuild_of: None,
        created_at: chrono::Utc::now(),
        updated_at: chrono::Utc::now(),
    }
}

fn vec_val(v: Vec<ScVal>) -> ScVal {
    ScVal::Vec(Some(ScVec(v.try_into().unwrap())))
}

fn s(v: &str) -> ScVal {
    ScVal::String(ScString(v.as_bytes().to_vec().try_into().unwrap()))
}

fn u128v(v: u128) -> ScVal {
    ScVal::U128(UInt128Parts {
        hi: (v >> 64) as u64,
        lo: v as u64,
    })
}

fn invoked(xdr: &str) -> (Vec<ScVal>, TransactionEnvelope) {
    let env = TransactionEnvelope::from_xdr_base64(xdr, Limits::none()).unwrap();
    let TransactionEnvelope::Tx(e) = &env else {
        panic!("not v1")
    };
    let OperationBody::InvokeHostFunction(op) = &e.tx.operations[0].body else {
        panic!("not an invoke")
    };
    let HostFunction::InvokeContract(c) = &op.host_function else {
        panic!("not a contract call")
    };
    assert_eq!(
        c.contract_address,
        ScAddress::Contract(ContractId(Hash(AM)))
    );
    assert_eq!(c.function_name.0.as_slice(), b"execute");
    (c.args.to_vec(), env)
}

fn builder(url: &str, factory: Option<Contract>) -> SorobanBuilder {
    SorobanBuilder {
        rpc: StellarRpc::new(url),
        access_manager: Contract(AM),
        loan_registry: Contract(REGISTRY),
        security_registry: None,
        deal_token_factory: factory,
        minter: None,
        max_time: Duration::from_secs(3600),
    }
}

#[tokio::test]
async fn each_call_executes_through_the_access_manager_with_its_args_and_the_simulated_footprint() {
    let borrower_ref = "ab".repeat(32);
    let cases = vec![
        (
            "update_mutable",
            json!({ "loan_id": 5, "status": "WatchList", "metadata_uri": "ipfs://u" }),
            REGISTRY,
            vec![
                ScVal::U32(5),
                vec_val(vec![symbol("WatchList")]),
                s("ipfs://u"),
            ],
        ),
        (
            "draw_loan",
            json!({ "mode": "execute", "metadata_uri": "ipfs://d", "economics": {
                "borrower_ref": borrower_ref, "original_facility_size": "1000",
                "original_senior_tranche": "800", "original_equity_tranche": "200",
                "original_offtaker_price": "340282366920938463463374607431768211455",
                "senior_interest_rate": 120_000, "origination_date": 1_700_000_000_u64,
                "original_maturity_date": 1_800_000_000_u64 } }),
            REGISTRY,
            vec![
                s("ipfs://d"),
                ScVal::Map(Some(ScMap(
                    vec![
                        (
                            "borrower_ref",
                            ScVal::Bytes(ScBytes(vec![0xab; 32].try_into().unwrap())),
                        ),
                        ("original_equity_tranche", u128v(200)),
                        ("original_facility_size", u128v(1000)),
                        ("original_maturity_date", ScVal::U64(1_800_000_000)),
                        ("original_offtaker_price", u128v(u128::MAX)),
                        ("original_senior_tranche", u128v(800)),
                        ("origination_date", ScVal::U64(1_700_000_000)),
                        ("senior_interest_rate", ScVal::U32(120_000)),
                    ]
                    .into_iter()
                    .map(|(k, val)| ScMapEntry {
                        key: symbol(k),
                        val,
                    })
                    .collect::<Vec<_>>()
                    .try_into()
                    .unwrap(),
                ))),
            ],
        ),
        (
            "rollover",
            json!({ "mode": "execute", "loan_id": 5, "new_rate_bps": 1250, "new_maturity": 1_900_000_000_u64 }),
            REGISTRY,
            vec![
                ScVal::U32(5),
                ScVal::U32(125_000),
                ScVal::U64(1_900_000_000),
            ],
        ),
        (
            "close_loan",
            json!({ "loan_id": 5, "reason": "EarlyRepayment" }),
            REGISTRY,
            vec![ScVal::U32(5), vec_val(vec![symbol("EarlyRepayment")])],
        ),
        (
            "register_deal",
            json!({ "loan_id": 5 }),
            FACTORY,
            vec![ScVal::U32(5)],
        ),
    ];
    for (t, params, target, inner) in cases {
        let simulated = Arc::new(Mutex::new(Vec::new()));
        let server = fake_rpc(simulated.clone()).await;
        let built = match builder(&server.url(), Some(Contract(FACTORY)))
            .build(&action(t, params))
            .await
        {
            Ok(b) => b,
            Err(BuildError::Refused(r)) => panic!("{t} refused: {r}"),
            Err(BuildError::Unavailable(e)) => panic!("{t} unavailable: {e:#}"),
        };
        let expected = vec![
            address_contract(&Contract(target)),
            symbol(t),
            vec_val(inner),
            address_account(&Ed25519Pub(VAULT)),
        ];
        let (args, env) = invoked(&built.xdr);
        assert_eq!(args, expected, "{t}: execute args");
        let probe = simulated.lock().unwrap().clone();
        assert_eq!(probe.len(), 1, "{t}: simulated once");
        assert_eq!(
            invoked(&probe[0]).0,
            expected,
            "{t}: the simulated call is the sent call"
        );

        let TransactionEnvelope::Tx(e) = env else {
            unreachable!()
        };
        assert_eq!(e.tx.seq_num.0, 42, "{t}: vault sequence + 1");
        let TransactionExt::V1(data) = e.tx.ext else {
            panic!("{t}: no soroban data")
        };
        let sim = footprint();
        assert_eq!(
            data.resources.footprint, sim.resources.footprint,
            "{t}: footprint"
        );
        assert_eq!(data.resources.instructions, 1200, "{t}: +20 % instructions");
        assert_eq!(data.resource_fee, 150, "{t}: +50 % resource fee");
        assert_eq!(e.tx.fee, 150 + STELLAR_FEE_STROOPS, "{t}: fee");
    }
}

#[test]
fn scheduled_rollover_goes_through_access_manager_schedule() {
    let params = json!({ "mode": "schedule", "loan_id": 5, "new_rate_bps": 1250, "new_maturity": 1_900_000_000_u64 });
    let (contract, function, args) = builder("http://unused", None)
        .invocation(&action("rollover", params), &Ed25519Pub(VAULT))
        .unwrap();
    assert_eq!(contract, Contract(AM));
    assert_eq!(function, "schedule");
    assert_eq!(args[1], symbol("rollover"));
    assert_eq!(args[3], ScVal::U64(0));
}

#[tokio::test]
async fn bad_params_and_a_missing_factory_are_refused_before_any_rpc_call() {
    let server = mockito::Server::new_async().await;
    let economics = |k: &str, v: Value| {
        let mut e = json!({ "borrower_ref": "ab".repeat(32), "original_facility_size": "1",
            "original_senior_tranche": "1", "original_equity_tranche": "1",
            "original_offtaker_price": "1", "senior_interest_rate": 1,
            "origination_date": 1, "original_maturity_date": 2 });
        e[k] = v;
        json!({ "mode": "execute", "metadata_uri": "ipfs://d", "economics": e })
    };
    let mut no_uri = economics("senior_interest_rate", json!(1));
    no_uri["metadata_uri"] = json!(" ");
    let cases = [
        (
            "draw_loan",
            json!({ "mode": "execute", "metadata_uri": "ipfs://d", "economics": {} }),
        ),
        (
            "rollover",
            json!({ "loan_id": 1, "new_rate_bps": 1, "new_maturity": 1 }),
        ),
        (
            "draw_loan",
            economics("original_senior_tranche", json!("-1")),
        ),
        (
            "draw_loan",
            economics(
                "original_offtaker_price",
                json!("340282366920938463463374607431768211456"),
            ),
        ),
        ("draw_loan", economics("borrower_ref", json!("abcd"))),
        ("draw_loan", economics("extra", json!(1))),
        ("draw_loan", no_uri),
        (
            "rollover",
            json!({ "mode": "execute", "loan_id": 1, "new_rate_bps": u32::MAX, "new_maturity": 1 }),
        ),
        ("close_loan", json!({ "loan_id": 1, "reason": "Default" })),
        ("register_deal", json!({ "loan_id": 1 })),
        ("register_deal", json!({ "loan_id": -1 })),
        ("burn_everything", json!({})),
    ];
    for (t, params) in cases {
        let r = builder(&server.url(), None)
            .build(&action(t, params.clone()))
            .await;
        assert!(
            matches!(r, Err(BuildError::Refused(_))),
            "{t} {params} must be refused"
        );
    }
}
