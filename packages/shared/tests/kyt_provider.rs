// ScreeningProvider profile-address keys (#2259) and the raw body each verdict carries (#2363).
// spec: docs/superpowers/specs/2026-12-02-aml-kyt-providers-design.md
use shared::elliptic::client::EllipticClient;
use shared::elliptic::config::EllipticSettings;
use shared::kyt::{KytProvider, ScreeningProvider, Verdict};

const STELLAR_SENDER: &str = "GA3D5KRYM6CB7OWQ6TWYRR3Z4T7GNZLKERYNZGGA5SOAOPIFY6YQHES5";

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
async fn elliptic_keeps_the_raw_provider_body_for_the_screening_record() {
    let mut server = mockito::Server::new_async().await;
    let elliptic_body = r#"{ "process_status": "complete", "risk_score": 0.1 }"#;
    server
        .mock("POST", "/v2/analyses/synchronous")
        .with_body(elliptic_body)
        .create_async()
        .await;
    let e = EllipticClient::new(EllipticSettings {
        base_url: server.url(),
        ..elliptic().settings().clone()
    });
    assert_eq!(
        raw_of(e.deposit_verdict("txhash", STELLAR_SENDER).await).as_deref(),
        Some(elliptic_body)
    );
}
