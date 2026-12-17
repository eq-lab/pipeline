// spec: GitHub issue #2913
use alloy::dyn_abi::{DynSolType, DynSolValue, JsonAbiExt, Specifier};
use alloy::json_abi::Function;
use alloy::primitives::{address, Address, B256, I256, U256};
use pipeline_api::trustee_evm_tx::{decode, EvmContractKind, EvmTxChain};
use serde_json::json;

const ACCESS_MANAGER: Address = address!("12C1215A74fCF3BF3E20D6A115c91f918d6773A6");
const LOAN_REGISTRY: Address = address!("6FEAEc68cf6deCBfb55Bea076B37FB46fDd8A8bB");
const MINTER: Address = address!("1111111111111111111111111111111111111111");
const REGISTRY: Address = address!("72d3928E9Dc1B84fF28795F8B63a3a3e2d3d9b1c");
const NFT: Address = address!("8de13B79B0E4C4581F54b2cFC73b6aA652A9FbEA");
const FACTORY: Address = address!("8F27570122481D9382bf5448f3B2637B4B4F46B0");

fn chain() -> EvmTxChain {
    EvmTxChain {
        contracts: vec![
            (EvmContractKind::AccessManager, ACCESS_MANAGER),
            (EvmContractKind::LoanRegistry, LOAN_REGISTRY),
            (EvmContractKind::Minter, MINTER),
            (EvmContractKind::SecurityRegistry, REGISTRY),
            (EvmContractKind::SecurityRecordNft, NFT),
            (EvmContractKind::DealTokenFactory, FACTORY),
        ],
    }
}

fn zero(ty: &DynSolType) -> DynSolValue {
    match ty {
        DynSolType::Bool => DynSolValue::Bool(false),
        DynSolType::Int(n) => DynSolValue::Int(I256::ZERO, *n),
        DynSolType::Uint(n) => DynSolValue::Uint(U256::ZERO, *n),
        DynSolType::FixedBytes(n) => DynSolValue::FixedBytes(B256::ZERO, *n),
        DynSolType::Address => DynSolValue::Address(Address::ZERO),
        DynSolType::Bytes => DynSolValue::Bytes(vec![]),
        DynSolType::String => DynSolValue::String(String::new()),
        DynSolType::Array(_) => DynSolValue::Array(vec![]),
        DynSolType::Tuple(items) => DynSolValue::Tuple(items.iter().map(zero).collect()),
        other => panic!("unsupported {other:?}"),
    }
}

fn calldata(signature: &str, args: Option<Vec<DynSolValue>>) -> Vec<u8> {
    let f = Function::parse(signature).unwrap();
    let args = args.unwrap_or_else(|| {
        f.inputs
            .iter()
            .map(|p| zero(&p.resolve().unwrap()))
            .collect()
    });
    f.abi_encode_input(&args).unwrap()
}

const REPAYMENT: &str = "(uint256,uint256,uint256,uint256,uint256,uint256,uint256)";
const TERMS: &str =
    "(uint32,uint32,uint32,uint64,uint64,uint8,uint64,uint32,uint32,uint64,uint64,uint32,uint32,uint64,uint64)";

#[test]
fn decodes_every_function_trustee_writes_on_evm() {
    let register = "register(uint256,uint256,(uint8,uint8,uint256,uint256,(uint8,string,string,bytes32,bytes32,(uint8,string),(uint8,bytes32)[])))";
    let draw = "drawLoan(string,(bytes32,uint256,uint256,uint256,uint256,uint32,uint64,uint64))";
    let repay = format!("repay(uint256,{REPAYMENT},uint64,bytes32,uint256)");
    let set_terms = format!("setTerms(uint256,{TERMS})");
    let cases: Vec<(Address, &str)> = vec![
        (LOAN_REGISTRY, draw),
        (LOAN_REGISTRY, "rollover(uint256,uint32,uint64)"),
        (LOAN_REGISTRY, "updateMutable(uint256,uint8,string)"),
        (LOAN_REGISTRY, "closeLoan(uint256,uint8)"),
        (LOAN_REGISTRY, "setDefault(uint256)"),
        (LOAN_REGISTRY, "cure(uint256)"),
        (LOAN_REGISTRY, "amendEconomics(uint256,uint32,uint64)"),
        (LOAN_REGISTRY, "adjustInterest(uint256,int256,bytes32)"),
        (LOAN_REGISTRY, "writeDown(uint256,uint256)"),
        (LOAN_REGISTRY, "closeDefaulted(uint256,uint8)"),
        (MINTER, "recordWireIn(address,uint256,uint64,bytes32)"),
        (MINTER, "assignWireIn(uint256,address)"),
        (MINTER, "returnWireIn(uint256,bytes32)"),
        (MINTER, "settleWireOut(uint256,uint256,uint64,bytes32)"),
        (MINTER, "cancelWireOut(uint256)"),
        (MINTER, "openRamp(uint8,uint256,bytes32)"),
        (MINTER, "closeRamp(uint256,uint256,bytes32)"),
        (MINTER, "recordExpense(uint256,uint64,bytes32)"),
        (MINTER, "disburse(uint256,uint256,uint64,bytes32)"),
        (MINTER, &repay),
        (MINTER, "reverseRepay(uint256,uint256,bytes32)"),
        (REGISTRY, &set_terms),
        (REGISTRY, "resolveFlag(uint256,uint256,uint8,bytes32)"),
        (REGISTRY, "releaseWithConsent(uint256,bytes32)"),
        (REGISTRY, register),
        (REGISTRY, "perfect(uint256,bytes32)"),
        (REGISTRY, "handover(uint256,uint256,bytes32)"),
        (REGISTRY, "attest(uint256)"),
        (REGISTRY, "release(uint256,bytes32)"),
        (REGISTRY, "reportMandateBreach(uint256,bytes32)"),
        (REGISTRY, "startEnforcement(uint256)"),
        (REGISTRY, "markEnforced(uint256,bytes32)"),
        (NFT, "setInspectors(address[])"),
        (NFT, "addDoc(uint256,uint8,bytes32)"),
        (
            NFT,
            "recordInspection(uint256,(address,uint8,uint64,uint256,uint256,bytes32,bytes32,string,string))",
        ),
        (FACTORY, "registerDeal(uint256)"),
    ];
    assert_eq!(cases.len(), 36);
    for (to, signature) in cases {
        let data = calldata(signature, None);
        let d = decode(&chain(), to, &data);
        let name = signature.split('(').next().unwrap();
        assert!(d.known, "{signature} is not recognised: {}", d.description);
        assert_eq!(d.call.function, name);
        assert!(d.call.args.is_object() && d.target.is_none());

        let wrapped = calldata(
            "execute(address,bytes)",
            Some(vec![DynSolValue::Address(to), DynSolValue::Bytes(data)]),
        );
        let d = decode(&chain(), ACCESS_MANAGER, &wrapped);
        assert!(d.known, "{signature} through execute: {}", d.description);
        assert_eq!(d.target.unwrap().function, name);
    }
}

#[test]
fn names_arguments_and_formats_usdc_with_six_decimals() {
    let data = calldata(
        "disburse(uint256,uint256,uint64,bytes32)",
        Some(vec![
            DynSolValue::Uint(U256::from(7), 256),
            DynSolValue::Uint(U256::from(1_234_567_u64), 256),
            DynSolValue::Uint(U256::from(1_700_000_000_u64), 64),
            DynSolValue::FixedBytes([0xab; 32].into(), 32),
        ]),
    );
    let d = decode(&chain(), MINTER, &data);
    assert_eq!(
        d.call.args,
        json!({"loanId": "7", "amount": "1234567", "valueDate": "1700000000",
               "refHash": format!("0x{}", "ab".repeat(32))})
    );
    assert!(d
        .description
        .starts_with("Disburse a loan on Minter — loanId 7, amount 1.234567 USDC"));

    let data = calldata(
        "writeDown(uint256,uint256)",
        Some(vec![
            DynSolValue::Uint(U256::from(1), 256),
            DynSolValue::Uint(U256::from(5), 256),
        ]),
    );
    assert!(decode(&chain(), LOAN_REGISTRY, &data)
        .description
        .contains("amount 0.000005 USDC"));

    let draw = calldata(
        "drawLoan(string,(bytes32,uint256,uint256,uint256,uint256,uint32,uint64,uint64))",
        None,
    );
    let d = decode(&chain(), LOAN_REGISTRY, &draw);
    assert_eq!(d.call.args["economics"]["originalFacilitySize"], "0");
    assert!(d.description.contains("originalFacilitySize 0.000000 USDC"));
}

#[test]
fn access_manager_execute_and_schedule_decode_the_nested_call() {
    let inner = calldata(
        "cure(uint256)",
        Some(vec![DynSolValue::Uint(U256::from(42), 256)]),
    );
    let execute = calldata(
        "execute(address,bytes)",
        Some(vec![
            DynSolValue::Address(LOAN_REGISTRY),
            DynSolValue::Bytes(inner.clone()),
        ]),
    );
    let d = decode(&chain(), ACCESS_MANAGER, &execute);
    assert!(d.known);
    assert_eq!(d.call.function, "execute");
    let target = d.target.unwrap();
    assert_eq!(target.contract_address, LOAN_REGISTRY.to_checksum(None));
    assert_eq!(target.function, "cure");
    assert_eq!(target.args, json!({"loanId": "42"}));
    assert_eq!(
        d.description,
        "Execute via AccessManager: Cure a loan default on LoanRegistry — loanId 42"
    );

    let schedule = calldata(
        "schedule(address,bytes,uint48)",
        Some(vec![
            DynSolValue::Address(LOAN_REGISTRY),
            DynSolValue::Bytes(inner),
            DynSolValue::Uint(U256::from(1_800_000_000_u64), 48),
        ]),
    );
    let d = decode(&chain(), ACCESS_MANAGER, &schedule);
    assert!(d.known);
    assert!(d
        .description
        .starts_with("Schedule via AccessManager: Cure a loan default"));
    assert!(d.description.ends_with("— when 2027-01-15 08:00 UTC"));
}

#[test]
fn unknown_address_selector_or_nested_target_is_not_known() {
    let stranger = address!("2222222222222222222222222222222222222222");
    let data = calldata("cure(uint256)", None);
    let d = decode(&chain(), stranger, &data);
    assert!(!d.known);
    assert!(d.description.starts_with("Unrecognised call: 0x"));
    assert!(d.description.contains(&stranger.to_checksum(None)));

    let d = decode(
        &chain(),
        LOAN_REGISTRY,
        &calldata("unknownThing(uint256)", None),
    );
    assert!(!d.known);

    let relayed = calldata(
        "execute(address,bytes)",
        Some(vec![
            DynSolValue::Address(stranger),
            DynSolValue::Bytes(data),
        ]),
    );
    let d = decode(&chain(), ACCESS_MANAGER, &relayed);
    assert!(!d.known);
    assert_eq!(d.call.function, "execute");
    assert!(d
        .description
        .starts_with("Execute via AccessManager: Unrecognised call"));

    assert!(!decode(&chain(), LOAN_REGISTRY, &[]).known);
}
