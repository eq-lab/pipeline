use alloy::primitives::{address, B256};
use alloy::rpc::types::Log;

use pipeline_worker::indexer::evm_parsers::is_emitted_by;
use pipeline_worker::indexer::security_registry_parsers::benchmark_string;

fn padded(s: &str) -> B256 {
    let mut b = [0u8; 32];
    b[..s.len()].copy_from_slice(s.as_bytes());
    B256::from(b)
}

#[test]
fn benchmark_trims_trailing_nuls() {
    assert_eq!(benchmark_string(&padded("PAR")), "PAR");
}

#[test]
fn benchmark_all_zero_falls_back_to_hex() {
    assert_eq!(benchmark_string(&B256::ZERO), "0".repeat(64));
}

#[test]
fn benchmark_non_ascii_falls_back_to_hex() {
    let mut b = [0u8; 32];
    b[0] = 0xff;
    b[1] = b'A';
    assert_eq!(benchmark_string(&B256::from(b)), hex::encode(b));
}

#[test]
fn benchmark_interior_nul_falls_back_to_hex() {
    let mut b = [0u8; 32];
    b[0] = b'A';
    b[2] = b'B';
    assert_eq!(benchmark_string(&B256::from(b)), hex::encode(b));
}

#[test]
fn benchmark_full_width_ascii_is_not_trimmed() {
    let s = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdef";
    assert_eq!(benchmark_string(&padded(s)), s);
}

#[test]
fn a_log_is_claimed_only_by_its_emitter() {
    let emitter = address!("b3D45A8E4816321F806a5eDCB62330CAaC23b26f");
    let other = address!("bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb");
    let mut log = Log::default();
    log.inner.address = emitter;
    assert!(is_emitted_by(&log, &[emitter]));
    assert!(!is_emitted_by(&log, &[other]));
    assert!(!is_emitted_by(&log, &[]));
}
