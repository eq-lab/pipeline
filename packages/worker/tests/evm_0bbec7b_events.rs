// spec: docs/exec-plans/active/issue-2851-evm-abis-0bbec7b.md#follow-ups
use alloy::{
    primitives::{address, b256, Address, FixedBytes, LogData, U256},
    rpc::types::Log,
    sol,
    sol_types::SolEvent,
};
use serde_json::{json, Value};

use pipeline_worker::indexer::parsers::{
    parse_deposit_manager_event, parse_interest_settled, parse_loan_registry_setter,
    parse_minter_event,
};
use pipeline_worker::indexer::security_registry_parsers::dispatch_security_registry;

sol! {
    event YieldBooked(uint256 indexed epoch, uint256 amount);
    event TreasurySet(address treasury);
    event CustodiansSet(address[] custodians);
    event YieldCustodiansSet(address source, address destination);
    event InterestSettled(uint256 indexed loanId, uint256 accrued, uint256 paid, uint256 waived);
    event CapitalWalletSet(address capitalWallet);
    event MaxFeeBpsSet(uint32 maxFeeBps);
    event MaxResidualSet(uint256 maxResidual);
    event RateLimitApplied(uint256 timestamp, uint256 updatedWindowCumulativeMint);
    event TxLimitIncreased(uint256 newTxLimit);
    event TxLimitDecreased(uint256 newTxLimit);
    event WindowLimitIncreased(uint256 newWindowLimit);
    event WindowLimitDecreased(uint256 newWindowLimit);
    event CustodianSet(address newCustodian);
    event MinDepositSet(uint256 newMinDeposit);
    event RecordPaidDown(uint256 indexed loanId, uint256 indexed recordId, uint256 previousQuantity, uint256 newQuantity, bytes32 evidenceHash);
}

const CONTRACT: Address = address!("aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa");
const NFT: Address = address!("bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb");
const A: Address = address!("1111111111111111111111111111111111111111");
const B: Address = address!("2222222222222222222222222222222222222222");
const HASH: FixedBytes<32> =
    b256!("abcd00000000000000000000000000000000000000000000000000000000ef01");

fn log_of<E: SolEvent>(ev: &E) -> Log {
    let data = ev.encode_log_data();
    Log {
        inner: alloy::primitives::Log {
            address: CONTRACT,
            data: LogData::new(data.topics().to_vec(), data.data).unwrap(),
        },
        block_number: Some(42),
        transaction_hash: Some(HASH),
        log_index: Some(7),
        ..Default::default()
    }
}

fn check(parsed: Option<shared::events::ContractLog>, name: &str, params: &Value) {
    let ev = parsed.unwrap_or_else(|| panic!("{name} not decoded"));
    assert_eq!(ev.event_name, name);
    assert_eq!((ev.block_number, ev.log_index), (42, 7));
    assert_eq!(&ev.params, params, "{name}");
}

fn u(v: u64) -> U256 {
    U256::from(v)
}

#[test]
fn minter_yield_and_setter_events_decode() {
    let cases = [
        (
            log_of(&YieldBooked {
                epoch: u(3),
                amount: u(500),
            }),
            "YieldBooked",
            json!({ "epoch": "3", "amount": "500" }),
        ),
        (
            log_of(&TreasurySet { treasury: A }),
            "TreasurySet",
            json!({ "treasury": A.to_checksum(None) }),
        ),
        (
            log_of(&CustodiansSet {
                custodians: vec![A, B],
            }),
            "CustodiansSet",
            json!({ "custodians": [A.to_checksum(None), B.to_checksum(None)] }),
        ),
        (
            log_of(&YieldCustodiansSet {
                source: A,
                destination: B,
            }),
            "YieldCustodiansSet",
            json!({ "source": A.to_checksum(None), "destination": B.to_checksum(None) }),
        ),
    ];
    for (log, name, params) in cases {
        check(parse_minter_event(&log), name, &params);
    }
}

#[test]
fn loan_registry_interest_settled_and_setters_decode() {
    let settled = log_of(&InterestSettled {
        loanId: u(9),
        accrued: u(30),
        paid: u(20),
        waived: u(10),
    });
    check(
        parse_interest_settled(&settled),
        "InterestSettled",
        &json!({ "loan_id": "9", "accrued": "30", "paid": "20", "waived": "10" }),
    );
    assert!(parse_loan_registry_setter(&settled).is_none());

    let cases = [
        (
            log_of(&CapitalWalletSet { capitalWallet: A }),
            "CapitalWalletSet",
            json!({ "capital_wallet": A.to_checksum(None) }),
        ),
        (
            log_of(&MaxFeeBpsSet { maxFeeBps: 5_000 }),
            "MaxFeeBpsSet",
            json!({ "max_fee_bps": 5_000 }),
        ),
        (
            log_of(&MaxResidualSet { maxResidual: u(77) }),
            "MaxResidualSet",
            json!({ "max_residual": "77" }),
        ),
    ];
    for (log, name, params) in cases {
        check(parse_loan_registry_setter(&log), name, &params);
    }
}

#[test]
fn deposit_manager_rate_limit_and_setter_events_decode() {
    let cases = [
        (
            log_of(&RateLimitApplied {
                timestamp: u(1_700_000_000),
                updatedWindowCumulativeMint: u(123),
            }),
            "RateLimitApplied",
            json!({ "timestamp": "1700000000", "window_cumulative_mint": "123" }),
        ),
        (
            log_of(&TxLimitIncreased { newTxLimit: u(5) }),
            "TxLimitIncreased",
            json!({ "tx_limit": "5" }),
        ),
        (
            log_of(&TxLimitDecreased { newTxLimit: u(4) }),
            "TxLimitDecreased",
            json!({ "tx_limit": "4" }),
        ),
        (
            log_of(&WindowLimitIncreased {
                newWindowLimit: u(8),
            }),
            "WindowLimitIncreased",
            json!({ "window_limit": "8" }),
        ),
        (
            log_of(&WindowLimitDecreased {
                newWindowLimit: u(6),
            }),
            "WindowLimitDecreased",
            json!({ "window_limit": "6" }),
        ),
        (
            log_of(&CustodianSet { newCustodian: A }),
            "CustodianSet",
            json!({ "custodian": A.to_checksum(None) }),
        ),
        (
            log_of(&MinDepositSet {
                newMinDeposit: u(10),
            }),
            "MinDepositSet",
            json!({ "min_deposit": "10" }),
        ),
    ];
    for (log, name, params) in cases {
        check(parse_deposit_manager_event(&log), name, &params);
    }
}

#[test]
fn security_registry_record_paid_down_decodes() {
    let log = log_of(&RecordPaidDown {
        loanId: u(1),
        recordId: u(2),
        previousQuantity: u(100),
        newQuantity: u(60),
        evidenceHash: HASH,
    });
    check(
        dispatch_security_registry(&log, CONTRACT, NFT),
        "SecurityRecordPaidDown",
        &json!({
            "loan_id": "1",
            "record_id": "2",
            "previous_quantity": "100",
            "new_quantity": "60",
            "evidence_hash": "abcd00000000000000000000000000000000000000000000000000000000ef01",
        }),
    );
}
