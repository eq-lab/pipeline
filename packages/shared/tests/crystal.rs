use shared::crystal::config::blockchain_for_chain;
use shared::crystal::models::CrystalResponse;

#[test]
fn per_chain_blockchain_overrides_global_and_absence_keeps_global() {
    std::env::set_var("CHAIN_987654_CRYSTAL_BLOCKCHAIN", "bsc");
    let global = || Some("eth".to_owned());
    assert_eq!(
        blockchain_for_chain(987_654, global()),
        Some("bsc".to_owned())
    );
    assert_eq!(blockchain_for_chain(987_655, global()), global());
    assert_eq!(blockchain_for_chain(987_655, None), None);
}

#[test]
fn blank_per_chain_blockchain_falls_back_to_global() {
    std::env::set_var("CHAIN_987656_CRYSTAL_BLOCKCHAIN", "");
    std::env::set_var("CHAIN_987657_CRYSTAL_BLOCKCHAIN", "  \t");
    let global = || Some("eth".to_owned());
    assert_eq!(blockchain_for_chain(987_656, global()), global());
    assert_eq!(blockchain_for_chain(987_657, global()), global());
    assert_eq!(blockchain_for_chain(987_656, None), None);
}

#[test]
fn parse_no_data_response() {
    let json = r#"{"meta":{"calls_left":476,"calls_used":24,"error_code":0,"error_message":"","riskscore_profile":{"id":0,"name":"Default - equal influence"},"server_time":1778164823}}"#;

    let resp: CrystalResponse = serde_json::from_str(json).unwrap();
    assert!(resp.data.is_none());
    assert_eq!(resp.meta.error_code, 0);
}
