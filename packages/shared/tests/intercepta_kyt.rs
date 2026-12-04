// Intercepta KYT adapter (#2373) against the recorded 2026-12-02 Stellar response (stellar-kyt-hash-low.json)
// and the vendor guide's examples (guide-*.json, not recorded by us; error shapes from the guide); no live calls.
// spec: docs/superpowers/specs/2026-12-02-aml-kyt-providers-design.md#intercepta-kyt-adapter
use std::time::{Duration, Instant};

use mockito::Matcher;
use serde_json::json;
use shared::chains::ChainKind;
use shared::intercepta::{InterceptaClient, InterceptaKyt, InterceptaSettings};
use shared::kyt::{
    AmlProvider, KytProvider, NotIndexedYet, Permanent, RateLimited, ScreeningProvider, Verdict,
};

const KEY: &str = "test-key";
const FRESH: &str = "0xbd90e45e5eb44a8c1ad3f12524848872837ad673";
const EVM_TX: &str = "0x5c504ed432cb51138bcf09aa5e8a410dd4a1e204ef84bfed1be16dfba1b22060";
// The hash of the recorded Stellar call.
const STELLAR_TX: &str = "e5c1d06ef67a19252de1ac72297842ef7b5c9657364a99b53628448365b5748a";

fn fixture(name: &str) -> String {
    std::fs::read_to_string(format!(
        "{}/tests/fixtures/intercepta/{name}",
        env!("CARGO_MANIFEST_DIR")
    ))
    .unwrap()
}

fn settings(vars: &[(&str, &str)]) -> InterceptaSettings {
    InterceptaSettings::parse(|k| {
        (k == "INTERCEPTA_API_KEY")
            .then(|| KEY.to_owned())
            .or_else(|| {
                vars.iter()
                    .find(|(n, _)| *n == k)
                    .map(|(_, v)| (*v).to_owned())
            })
    })
    .unwrap()
}

fn kyt(url: String, chain_id: i64, kind: ChainKind) -> InterceptaKyt {
    let client = InterceptaClient::new(InterceptaSettings {
        base_url: url,
        min_interval: Duration::ZERO,
        backoff_429: Duration::from_millis(300),
        kyt_not_indexed_backoff: Duration::from_millis(100),
        kyt_not_indexed_window: Duration::from_millis(250),
        ..settings(&[])
    });
    InterceptaKyt::new(client, chain_id, kind)
}

// The guide's error envelope (guide-kyt-404.json): `code` inside `response`.
fn error_body(status: usize, code: &str) -> String {
    json!({
        "status": status,
        "response": { "statusCode": status, "message": code, "error": "Error", "code": code },
        "errors": [{ "field": "transactionHash", "message": code }],
    })
    .to_string()
}

// The guide's 503 shape: `statusCode`, `message` and `code` at the top level.
fn error_503(code: &str) -> String {
    json!({ "statusCode": 503, "message": code, "code": code }).to_string()
}

// The 429 body our trial key received.
const RATE_LIMITED: &str = r#"{"status":429,"response":"API Key rate limit is reached","errors":[{"field":"","message":"API Key rate limit is reached"}]}"#;

async fn serve(
    server: &mut mockito::Server,
    chain: &str,
    hash: &str,
    status: usize,
    body: &str,
) -> mockito::Mock {
    server
        .mock("POST", "/v2/extension/kyt/transaction")
        .match_query(Matcher::UrlEncoded("chainId".into(), chain.into()))
        .match_header("X-API-KEY", KEY)
        .match_body(Matcher::Json(
            json!({ "transactionHash": hash, "mode": "deep" }),
        ))
        .with_status(status)
        .with_body(body)
        .create_async()
        .await
}

fn flagged(v: Verdict) -> bool {
    match v {
        Verdict::Clear(_) => false,
        Verdict::Flagged(_) => true,
        Verdict::Unavailable(e) => panic!("expected a verdict, got {e:#}"),
    }
}

// lp_profiles stores EVM addresses lowercased and Stellar Strkeys as they are; a flagged
// deposit marks the profile under this key, so a wrong key would leave the sender allowed.
#[test]
fn marks_the_lowercased_evm_profile_and_keeps_the_stellar_case() {
    let evm = kyt("http://localhost".into(), 1, ChainKind::Evm);
    assert_eq!(evm.name(), "Intercepta");
    assert_eq!(
        evm.profile_address("0xAbC0000000000000000000000000000000000001"),
        "0xabc0000000000000000000000000000000000001"
    );
    let stellar_sender = "GA3D5KRYM6CB7OWQ6TWYRR3Z4T7GNZLKERYNZGGA5SOAOPIFY6YQHES5";
    assert_eq!(
        kyt("http://localhost".into(), 900, ChainKind::Stellar).profile_address(stellar_sender),
        stellar_sender
    );
}

#[tokio::test]
async fn recorded_stellar_low_is_clear_and_keeps_the_whole_response() {
    let mut server = mockito::Server::new_async().await;
    let body = fixture("stellar-kyt-hash-low.json");
    let m = serve(&mut server, "stellar", STELLAR_TX, 200, &body).await;
    let k = kyt(server.url(), 900, ChainKind::Stellar);
    match k
        .deposit_verdict(
            STELLAR_TX,
            "GANNTI6OTKR6WSOVOIGUMT7GMSSEPV3UL3W4VI22VLFW3NT5ABOZ2YFB",
        )
        .await
    {
        Verdict::Clear(s) => {
            assert_eq!(s.raw.as_deref(), Some(body.as_str()));
            assert_eq!(s.score, 0.0);
            assert_eq!(s.signals["riskLevel"], "Low");
            assert_eq!(s.signals["mode"], "deep");
            assert_eq!(s.signals["traits"], json!([]));
            assert_eq!(s.signals["detectors"], json!([]));
        }
        other => panic!("expected clear, got {other:?}"),
    }
    m.assert_async().await;
}

#[tokio::test]
async fn guide_evm_low_is_clear_with_the_numeric_chain_id() {
    let mut server = mockito::Server::new_async().await;
    let body = fixture("guide-evm-kyt-low.json");
    let m = serve(&mut server, "1", EVM_TX, 200, &body).await;
    assert!(!flagged(
        kyt(server.url(), 1, ChainKind::Evm)
            .deposit_verdict(EVM_TX, "0x75bbded46be059da7a3985f1d560c5629abefdf3")
            .await
    ));
    m.assert_async().await;
}

#[tokio::test]
async fn guide_evm_high_is_flagged_and_keeps_the_whole_response() {
    let mut server = mockito::Server::new_async().await;
    let body = fixture("guide-evm-kyt-high.json");
    let m = serve(&mut server, "8453", EVM_TX, 200, &body).await;
    match kyt(server.url(), 8453, ChainKind::Evm)
        .deposit_verdict(EVM_TX, "0x1c2f54a19c369737e9c8e24201adedf54bd75a4f")
        .await
    {
        Verdict::Flagged(s) => {
            assert_eq!(s.raw.as_deref(), Some(body.as_str()));
            assert_eq!(s.score, 100.0);
            assert_eq!(s.signals["riskLevel"], "High");
            assert_eq!(s.signals["detectors"][0]["code"], "MALICIOUS_ADDRESS");
            assert_eq!(s.signals["traits"][0]["name"], "mixer_transfers");
        }
        other => panic!("expected flagged, got {other:?}"),
    }
    m.assert_async().await;
}

#[test]
fn guide_evm_high_detector_flags_on_its_own() {
    // The guide's High example with riskLevel lowered: MALICIOUS_ADDRESS alone flags it, unless the
    // configured list leaves it out (its only trait, mixer_transfers, is not on the hard-fail list).
    let body = fixture("guide-evm-kyt-high.json").replace(r#""High""#, r#""Low""#);
    assert!(settings(&[]).map_kyt(body.clone()).unwrap().0);
    let only_drainer = settings(&[("INTERCEPTA_KYT_DETECTORS", "WALLET_DRAINER")]);
    assert!(!only_drainer.map_kyt(body).unwrap().0);
}

#[tokio::test]
async fn malformed_hashes_make_no_call() {
    let mut server = mockito::Server::new_async().await;
    let m = server
        .mock("POST", Matcher::Any)
        .expect(0)
        .create_async()
        .await;
    let evm = kyt(server.url(), 1, ChainKind::Evm);
    let stellar = kyt(server.url(), 900, ChainKind::Stellar);
    for v in [
        evm.deposit_verdict(&EVM_TX[2..], "s").await,
        evm.deposit_verdict(&EVM_TX[..64], "s").await,
        stellar
            .deposit_verdict(&format!("0x{STELLAR_TX}"), "s")
            .await,
        stellar
            .deposit_verdict(&STELLAR_TX.replace('e', "g"), "s")
            .await,
    ] {
        assert!(matches!(v, Verdict::Unavailable(_)), "{v:?}");
    }
    m.assert_async().await;
}

#[tokio::test]
async fn errors_are_unavailable_without_retry_and_never_carry_the_key() {
    let mut server = mockito::Server::new_async().await;
    for (status, code, body) in [
        (400, "BAD_REQUEST", error_body(400, "BAD_REQUEST")),
        (
            403,
            "Access denied: missing required permission",
            error_body(403, "Access denied: missing required permission"),
        ),
        (404, "TRANSACTION_NOT_FOUND", fixture("guide-kyt-404.json")),
        (
            422,
            "INITIATOR_NOT_VERIFIED",
            error_body(422, "INITIATOR_NOT_VERIFIED"),
        ),
        (
            503,
            "INITIATOR_SCREENING_FAILED",
            error_503("INITIATOR_SCREENING_FAILED"),
        ),
        (
            503,
            "RECIPIENT_SCREENING_FAILED",
            error_503("RECIPIENT_SCREENING_FAILED"),
        ),
        (
            503,
            "TRANSACTION_LOOKUP_FAILED",
            error_503("TRANSACTION_LOOKUP_FAILED"),
        ),
    ] {
        let m = serve(&mut server, "1", EVM_TX, status, &body)
            .await
            .expect(1);
        match kyt(server.url(), 1, ChainKind::Evm)
            .deposit_verdict(EVM_TX, "s")
            .await
        {
            Verdict::Unavailable(e) => {
                let text = format!("{e:#}");
                assert!(text.contains(code) && !text.contains(KEY), "{text}");
                assert_eq!(e.is::<Permanent>(), matches!(status, 404 | 422), "{status}");
            }
            other => panic!("{status}: expected unavailable, got {other:?}"),
        }
        m.assert_async().await;
        m.remove_async().await;
    }
}

// A 404 or 422 without the vendor's own code (a wrong base URL, a proxy, another validation
// error) must stay retryable, or one misconfiguration would park every deposit (#2404).
#[tokio::test]
async fn only_the_vendor_codes_make_404_and_422_permanent() {
    let mut server = mockito::Server::new_async().await;
    for (status, body) in [
        (404, "not faked".to_owned()),
        (404, "<html>404 Not Found</html>".to_owned()),
        (404, error_body(404, "ROUTE_NOT_FOUND")),
        (422, error_body(422, "INVALID_MODE")),
        (422, String::new()),
        (422, error_body(422, "TRANSACTION_NOT_FOUND")),
    ] {
        let m = serve(&mut server, "1", EVM_TX, status, &body)
            .await
            .expect(1);
        match kyt(server.url(), 1, ChainKind::Evm)
            .deposit_verdict(EVM_TX, "s")
            .await
        {
            Verdict::Unavailable(e) => assert!(!e.is::<Permanent>(), "{status} {body}: {e:#}"),
            other => panic!("{status} {body}: expected unavailable, got {other:?}"),
        }
        m.assert_async().await;
        m.remove_async().await;
    }
}

fn not_indexed_due(v: Verdict) -> Duration {
    match v {
        Verdict::Unavailable(e) => e.downcast_ref::<NotIndexedYet>().expect("not indexed").0,
        other => panic!("expected not indexed, got {other:?}"),
    }
}

#[tokio::test]
async fn not_indexed_returns_at_once_and_is_retried_when_due_within_the_window_then_unavailable() {
    let mut server = mockito::Server::new_async().await;
    let m = serve(
        &mut server,
        "1",
        EVM_TX,
        409,
        &error_body(409, "TRANSACTION_NOT_INDEXED"),
    )
    .await
    .expect(3);
    let k = kyt(server.url(), 1, ChainKind::Evm);
    let first = not_indexed_due(k.deposit_verdict(EVM_TX, "s").await);
    assert!(first <= Duration::from_millis(100), "{first:?}");
    assert!(not_indexed_due(k.deposit_verdict(EVM_TX, "s").await) <= first);
    tokio::time::sleep(first).await;
    let second = not_indexed_due(k.deposit_verdict(EVM_TX, "s").await);
    assert!(second > first, "{second:?}");
    tokio::time::sleep(second).await;
    match k.deposit_verdict(EVM_TX, "s").await {
        Verdict::Unavailable(e) => {
            assert!(e.downcast_ref::<NotIndexedYet>().is_none(), "{e:#}");
            assert!(
                format!("{e:#}").contains("TRANSACTION_NOT_INDEXED"),
                "{e:#}"
            );
        }
        other => panic!("expected unavailable, got {other:?}"),
    }
    m.assert_async().await;
}

// #2443: the vendor answers 409 for about 3 minutes, then 200, at the default 60 s tick.
#[tokio::test]
async fn not_indexed_survives_a_tick_longer_than_the_backoff() {
    let mut server = mockito::Server::new_async().await;
    let conflict = serve(
        &mut server,
        "1",
        EVM_TX,
        409,
        &error_body(409, "TRANSACTION_NOT_INDEXED"),
    )
    .await;
    let k = InterceptaKyt::new(
        InterceptaClient::new(InterceptaSettings {
            base_url: server.url(),
            min_interval: Duration::ZERO,
            // The defaults (backoff 30 s, horizon 120 s, tick 60 s) scaled by 1/300: the second
            // call must land before the 400 ms horizon, 200 ms of slack.
            kyt_not_indexed_backoff: Duration::from_millis(100),
            kyt_not_indexed_window: Duration::from_millis(400),
            ..settings(&[])
        }),
        1,
        ChainKind::Evm,
    );
    let tick = Duration::from_millis(200);
    // t = 0 and 60 s: before the horizon, deferred.
    not_indexed_due(k.deposit_verdict(EVM_TX, "s").await);
    tokio::time::sleep(tick).await;
    not_indexed_due(k.deposit_verdict(EVM_TX, "s").await);
    // t = 120 s: the horizon is exhausted, a plain Unavailable.
    tokio::time::sleep(tick).await;
    match k.deposit_verdict(EVM_TX, "s").await {
        Verdict::Unavailable(e) => assert!(e.downcast_ref::<NotIndexedYet>().is_none(), "{e:#}"),
        other => panic!("expected unavailable at the horizon, got {other:?}"),
    }
    // Indexed after about 3 minutes: a later tick screens it.
    conflict.remove_async().await;
    serve(
        &mut server,
        "1",
        EVM_TX,
        200,
        &fixture("guide-evm-kyt-low.json"),
    )
    .await;
    loop {
        tokio::time::sleep(tick).await;
        match k.deposit_verdict(EVM_TX, "s").await {
            Verdict::Clear(_) => break,
            other => {
                not_indexed_due(other);
            }
        }
    }
}

#[tokio::test]
async fn not_indexed_then_indexed_is_screened() {
    let mut server = mockito::Server::new_async().await;
    let conflict = serve(
        &mut server,
        "stellar",
        STELLAR_TX,
        409,
        &error_body(409, "TRANSACTION_NOT_INDEXED"),
    )
    .await
    .expect(1);
    let ok = serve(
        &mut server,
        "stellar",
        STELLAR_TX,
        200,
        &fixture("stellar-kyt-hash-low.json"),
    )
    .await
    .expect(1);
    let k = kyt(server.url(), 900, ChainKind::Stellar);
    tokio::time::sleep(not_indexed_due(k.deposit_verdict(STELLAR_TX, "s").await)).await;
    assert!(!flagged(k.deposit_verdict(STELLAR_TX, "s").await));
    conflict.assert_async().await;
    ok.assert_async().await;
}

#[tokio::test]
async fn rate_limit_is_unavailable_at_once_and_not_called_again_before_the_backoff() {
    let mut server = mockito::Server::new_async().await;
    let m = serve(&mut server, "1", EVM_TX, 429, RATE_LIMITED)
        .await
        .expect(1);
    let k = kyt(server.url(), 1, ChainKind::Evm);
    for _ in 0..2 {
        let v = k.deposit_verdict(EVM_TX, "s").await;
        assert!(rate_limited(v), "rate limited");
    }
    m.assert_async().await;
}

fn rate_limited(v: Verdict) -> bool {
    matches!(v, Verdict::Unavailable(e) if e.downcast_ref::<RateLimited>().is_some())
}

// #2444: one client per worker serves every chain and both check kinds. A 429 for one chain's deposit
// parks only that request: the other chain's KYT and an AML screen queued with it finish at once, and
// the parked one is screened after Retry-After.
#[tokio::test]
async fn rate_limit_on_one_chain_does_not_hold_up_the_other_chain_or_aml() {
    let mut server = mockito::Server::new_async().await;
    let limited = server
        .mock("POST", "/v2/extension/kyt/transaction")
        .match_query(Matcher::UrlEncoded("chainId".into(), "1".into()))
        .with_status(429)
        .with_header("Retry-After", "1")
        .with_body(RATE_LIMITED)
        .expect(1)
        .create_async()
        .await;
    let low = fixture("guide-evm-kyt-low.json");
    let other = serve(&mut server, "56", EVM_TX, 200, &low).await.expect(1);
    let aml = server
        .mock(
            "GET",
            format!("/v2/extension/account/{FRESH}/toxic-score").as_str(),
        )
        .with_status(200)
        .with_body(r#"{"toxicScore":0,"traits":[]}"#)
        .expect(1)
        .create_async()
        .await;
    let client = InterceptaClient::new(InterceptaSettings {
        base_url: server.url(),
        min_interval: Duration::from_millis(20),
        ..settings(&[])
    });
    let one = InterceptaKyt::new(client.clone(), 1, ChainKind::Evm);
    let two = InterceptaKyt::new(client.clone(), 56, ChainKind::Evm);
    let start = Instant::now();
    let (a, b, c) = tokio::join!(
        one.deposit_verdict(EVM_TX, "s"),
        two.deposit_verdict(EVM_TX, "s"),
        client.address_verdict(FRESH),
    );
    assert!(start.elapsed() < Duration::from_millis(500));
    assert!(rate_limited(a), "rate limited");
    assert!(!flagged(b));
    assert!(matches!(c, Verdict::Clear(_)), "{c:?}");
    limited.assert_async().await;
    other.assert_async().await;
    aml.assert_async().await;
    tokio::time::sleep(Duration::from_millis(1100)).await;
    let ok = serve(&mut server, "1", EVM_TX, 200, &low).await.expect(1);
    assert!(!flagged(one.deposit_verdict(EVM_TX, "s").await));
    ok.assert_async().await;
}

#[test]
fn mapping_of_risk_level_detectors_and_traits() {
    let body = |risk: &str, traits: serde_json::Value, detectors: serde_json::Value| {
        json!({
            "riskLevel": risk,
            "initiator": { "traits": traits },
            "scanTransaction": { "detectors": detectors },
        })
        .to_string()
    };
    let map = |s: &InterceptaSettings, b: String| s.map_kyt(b).map(|r| r.0);
    let d = settings(&[]);
    let none = || json!([]);
    assert!(!map(&d, body("Low", none(), none())).unwrap());
    assert!(map(&d, body("High", none(), none())).unwrap());
    assert!(map(&d, body("Medium", none(), none())).unwrap());
    let medium_clear = settings(&[("INTERCEPTA_KYT_MEDIUM", "clear")]);
    assert!(!map(&medium_clear, body("Medium", none(), none())).unwrap());

    for code in [
        "POISONING_ATTACK",
        "TRANSFER_TO_POISONING_ADDRESS",
        "MALICIOUS_ADDRESS",
        "WALLET_DRAINER",
        "WALLET_DRAINER_APPROVE",
    ] {
        let detector = json!([{ "code": code, "description": "guide shape" }]);
        assert!(map(&d, body("Low", none(), detector)).unwrap(), "{code}");
    }
    let detector = |code: &str| json!([{ "code": code, "description": "guide shape" }]);
    let only_drainer = settings(&[("INTERCEPTA_KYT_DETECTORS", "WALLET_DRAINER")]);
    assert!(!map(
        &only_drainer,
        body("Low", none(), detector("POISONING_ATTACK"))
    )
    .unwrap());
    assert!(map(
        &only_drainer,
        body("Low", none(), detector("WALLET_DRAINER"))
    )
    .unwrap());
    // A detector code mentioned only in another field does not match.
    assert!(!map(
        &only_drainer,
        body(
            "Low",
            none(),
            json!([{ "code": "POISONING_ATTACK", "description": "WALLET_DRAINER" }])
        )
    )
    .unwrap());
    // A detector without a code is an unknown shape: unavailable, never clear.
    assert!(map(&d, body("Low", none(), json!(["WALLET_DRAINER"]))).is_err());
    assert!(map(
        &d,
        body("Low", none(), json!([{ "name": "WALLET_DRAINER" }]))
    )
    .is_err());

    let t = |name: &str| json!([{ "name": name, "risk": 1 }]);
    assert!(map(&d, body("Low", t("sanction_address"), none())).unwrap());
    assert!(!map(&d, body("Low", t("non_kyc_transfers"), none())).unwrap());

    assert!(map(&d, body("Critical", none(), none())).is_err());
    assert!(map(&d, body("Low", json!([{}]), none())).is_err());
    assert!(map(&d, json!({ "riskLevel": "Low" }).to_string()).is_err());
    assert!(map(&d, error_503("TRANSACTION_LOOKUP_FAILED")).is_err());
    assert!(map(&d, fixture("guide-kyt-404.json")).is_err());
}

#[test]
fn kyt_config_defaults_and_startup_failures() {
    let d = settings(&[]);
    assert!(d.kyt_medium_flagged);
    assert_eq!(d.kyt_detectors.len(), 5);
    assert_eq!(d.kyt_not_indexed_window, Duration::from_secs(120));
    assert_eq!(d.kyt_not_indexed_backoff, Duration::from_secs(30));
    assert_eq!(
        settings(&[("INTERCEPTA_KYT_NOT_INDEXED_BACKOFF_SECS", "5")]).kyt_not_indexed_backoff,
        Duration::from_secs(5)
    );
    assert_eq!(
        settings(&[("INTERCEPTA_KYT_DETECTORS", " ")])
            .kyt_detectors
            .len(),
        5
    );
    // A leftover INTERCEPTA_KYT_MODE is ignored (#2456): KYT is always deep, and startup does not fail.
    for v in ["quick", "deep", "full"] {
        settings(&[("INTERCEPTA_KYT_MODE", v)]);
    }
    for (k, v) in [
        ("INTERCEPTA_KYT_MEDIUM", "review"),
        ("INTERCEPTA_KYT_DETECTORS", "PHISHING"),
        ("INTERCEPTA_KYT_DETECTORS", " , "),
        ("INTERCEPTA_KYT_NOT_INDEXED_SECS", "-1"),
        ("INTERCEPTA_KYT_NOT_INDEXED_BACKOFF_SECS", "-1"),
    ] {
        let parsed = InterceptaSettings::parse(|key| match key {
            "INTERCEPTA_API_KEY" => Some(KEY.to_owned()),
            _ if key == k => Some(v.to_owned()),
            _ => None,
        });
        assert!(parsed.is_err(), "{k}={v}");
    }
}
