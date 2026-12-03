// Characterization of relayer KYT steps 2a/2b (#2257), pinned before the provider refactor.
// spec: docs/design-docs/multi-chain-kyc-sharding.md
use mockito::{Matcher, Server};
use pipeline_worker::relayer::kyt_check;
use serde_json::json;
use shared::elliptic::client::EllipticClient;
use shared::elliptic::config::EllipticSettings;
use shared::kyc_repo::{UnverifiedTransfer, KYT_CLEAR, KYT_FAILED};

const STELLAR_SENDER: &str = "GA3D5KRYM6CB7OWQ6TWYRR3Z4T7GNZLKERYNZGGA5SOAOPIFY6YQHES5";
const TX: &str = "0xfeed";

fn elliptic(url: String) -> EllipticClient {
    EllipticClient::new(EllipticSettings {
        api_key: "k".into(),
        api_secret: "cw==".into(),
        base_url: url,
        asset: "holistic".into(),
        blockchain: "holistic".into(),
        risk_threshold: 0.5,
    })
}

fn transfer(event: &str, sender: Option<&str>) -> UnverifiedTransfer {
    UnverifiedTransfer {
        id: 7,
        event_name: event.into(),
        sender: sender.map(Into::into),
        receiver: None,
        amount: None,
        tx_hash: TX.into(),
        chain_id: 1,
    }
}

#[tokio::test]
async fn elliptic_deposit_runs_source_of_funds_with_sender_as_output_address_onto_tx_fields() {
    let mut server = Server::new_async().await;
    let m = server
        .mock("POST", "/v2/analyses/synchronous")
        .match_header("x-access-key", "k")
        .match_body(Matcher::Json(json!({
            "subject": {
                "output_type": "address", "asset": "holistic", "blockchain": "holistic",
                "type": "transaction", "hash": TX, "output_address": STELLAR_SENDER
            },
            "type": "source_of_funds",
            "customer_reference": STELLAR_SENDER
        })))
        .with_body(
            r#"{"risk_score":0.1,"evaluation_detail":[{"rule":"x"}],"process_status":"complete"}"#,
        )
        .create_async()
        .await;
    let r = kyt_check::kyt_transfer(
        &elliptic(server.url()),
        &transfer("DepositRequested", Some(STELLAR_SENDER)),
        None,
    )
    .await
    .unwrap();
    m.assert_async().await;
    assert_eq!(r.kyt_status, KYT_CLEAR);
    assert_eq!(r.tx_risk, Some(0.1));
    assert_eq!(r.tx_signals, Some(json!([{"rule": "x"}])));
    assert_eq!((r.sender_risk, r.sender_signals), (None, None));
}

#[tokio::test]
async fn elliptic_deposit_fails_at_the_threshold_or_on_triggered_rules() {
    for body in [
        r#"{"risk_score":0.5,"evaluation_detail":[],"process_status":"complete"}"#,
        r#"{"risk_score":0.0,"triggered_rules":[{"rule_name":"Sanctions"}],"process_status":"complete"}"#,
    ] {
        let mut server = Server::new_async().await;
        server
            .mock("POST", "/v2/analyses/synchronous")
            .with_body(body)
            .create_async()
            .await;
        let r = kyt_check::kyt_transfer(
            &elliptic(server.url()),
            &transfer("DepositRequested", Some(STELLAR_SENDER)),
            None,
        )
        .await
        .unwrap();
        assert_eq!(r.kyt_status, KYT_FAILED, "{body}");
        assert_eq!((r.sender_risk, r.sender_signals), (None, None), "{body}");
    }
}

#[tokio::test]
async fn elliptic_provider_error_is_unavailable_so_nothing_is_written() {
    let mut server = Server::new_async().await;
    let m = server
        .mock("POST", "/v2/analyses/synchronous")
        .with_status(500)
        .create_async()
        .await;
    assert!(kyt_check::kyt_transfer(
        &elliptic(server.url()),
        &transfer("DepositRequested", Some(STELLAR_SENDER)),
        None,
    )
    .await
    .is_err());
    m.assert_async().await;
}

#[tokio::test]
async fn elliptic_incomplete_analysis_is_unavailable_so_nothing_is_written() {
    let mut server = Server::new_async().await;
    server
        .mock("POST", "/v2/analyses/synchronous")
        .with_body(r#"{"risk_score":0.0,"process_status":"running"}"#)
        .create_async()
        .await;
    assert!(kyt_check::kyt_transfer(
        &elliptic(server.url()),
        &transfer("DepositRequested", Some(STELLAR_SENDER)),
        None,
    )
    .await
    .is_err());
}

#[tokio::test]
async fn elliptic_transfer_without_sender_errors_before_calling_the_provider() {
    let mut server = Server::new_async().await;
    let m = server
        .mock("POST", Matcher::Any)
        .expect(0)
        .create_async()
        .await;
    let err = kyt_check::kyt_transfer(
        &elliptic(server.url()),
        &transfer("DepositRequested", None),
        None,
    )
    .await
    .unwrap_err();
    assert!(err.to_string().contains("has no sender address"), "{err}");
    m.assert_async().await;
}
