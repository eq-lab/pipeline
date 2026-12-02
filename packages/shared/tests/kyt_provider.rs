// ScreeningProvider profile-address keys (#2259) and the raw body each verdict carries (#2363).
// spec: docs/superpowers/specs/2026-12-02-aml-kyt-providers-design.md
use shared::crystal::client::CrystalClient;
use shared::crystal::config::CrystalSettings;
use shared::elliptic::client::EllipticClient;
use shared::elliptic::config::EllipticSettings;
use shared::kyt::{AmlProvider, KytProvider, ScreeningProvider, Verdict};

const EVM_SENDER: &str = "0xAbC0000000000000000000000000000000000001";
const STELLAR_SENDER: &str = "GA3D5KRYM6CB7OWQ6TWYRR3Z4T7GNZLKERYNZGGA5SOAOPIFY6YQHES5";

fn crystal() -> CrystalClient {
    CrystalClient::new(CrystalSettings {
        api_key: "k".into(),
        base_url: "http://localhost".into(),
        blockchain: Some("eth".into()),
        token_id: "0".into(),
        risk_score_threshold: 0.7,
        hard_fail_signals: vec![],
    })
}

fn elliptic() -> EllipticClient {
    EllipticClient::new(EllipticSettings {
        api_key: "k".into(),
        api_secret: "cw==".into(),
        base_url: "http://localhost".into(),
        asset: "holistic".into(),
        blockchain: "holistic".into(),
        risk_threshold: 0.5,
    })
}

#[test]
fn crystal_marks_the_lowercased_evm_profile() {
    assert_eq!(
        crystal().profile_address(EVM_SENDER),
        "0xabc0000000000000000000000000000000000001"
    );
}

#[test]
fn elliptic_marks_the_stellar_profile_with_strkey_case_kept() {
    assert_eq!(elliptic().profile_address(STELLAR_SENDER), STELLAR_SENDER);
}

fn raw_of(v: Verdict) -> Option<String> {
    match v {
        Verdict::Clear(s) | Verdict::Flagged(s) => s.raw,
        Verdict::Unavailable(e) => panic!("{e:#}"),
    }
}

#[tokio::test]
async fn both_adapters_keep_the_raw_provider_body_for_the_screening_record() {
    let mut server = mockito::Server::new_async().await;
    let crystal_body = r#"{ "data": null, "meta": {"error_code":0,"error_message":""} }"#;
    let elliptic_body = r#"{ "process_status": "complete", "risk_score": 0.1 }"#;
    server
        .mock("POST", "/risk-check")
        .with_body(crystal_body)
        .create_async()
        .await;
    server
        .mock("POST", "/v2/wallet/synchronous")
        .with_body(elliptic_body)
        .create_async()
        .await;
    let c = CrystalClient::new(CrystalSettings {
        base_url: server.url(),
        ..crystal().settings().clone()
    });
    let e = EllipticClient::new(EllipticSettings {
        base_url: server.url(),
        ..elliptic().settings().clone()
    });
    assert_eq!(
        raw_of(c.deposit_verdict("0xfeed", EVM_SENDER).await).as_deref(),
        Some(crystal_body)
    );
    assert_eq!(
        raw_of(e.address_verdict(STELLAR_SENDER).await).as_deref(),
        Some(elliptic_body)
    );
}
