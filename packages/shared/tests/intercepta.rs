// Intercepta AML adapter against the recorded trial responses (#2364, stellar-quick-scam #2427), the vendor Stellar guide's
// examples (stellar-guide-*.json, not recorded by us) and synthetic-stellar-* fixtures; no live calls.
// spec: docs/superpowers/specs/2026-12-02-aml-kyt-providers-design.md#intercepta-aml-adapter
use std::time::{Duration, Instant};

use mockito::Matcher;
use shared::chains::ChainKind;
use shared::intercepta::{InterceptaClient, InterceptaSettings};
use shared::kyt::{AmlProvider, RateLimited, Screening, ScreeningProvider, Verdict};
use stellar_strkey::{ed25519, Contract};

const KEY: &str = "test-key";
const LAZARUS: &str = "0x098b716b8aaf21512996dc57eb0615e2383e2f96";
const VITALIK: &str = "0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045";
const FRESH: &str = "0xbd90e45e5eb44a8c1ad3f12524848872837ad673";

fn fixture(name: &str) -> String {
    std::fs::read_to_string(format!(
        "{}/tests/fixtures/intercepta/{name}",
        env!("CARGO_MANIFEST_DIR")
    ))
    .unwrap()
}

fn defaults() -> InterceptaSettings {
    InterceptaSettings::parse(|k| (k == "INTERCEPTA_API_KEY").then(|| KEY.to_owned())).unwrap()
}

fn client(url: String) -> InterceptaClient {
    InterceptaClient::new(InterceptaSettings {
        base_url: url,
        min_interval: Duration::ZERO,
        backoff_429: Duration::from_millis(300),
        ..defaults()
    })
}

fn path(addr: &str, scan: &str) -> String {
    format!("/v2/extension/account/{}/{scan}", addr.to_lowercase())
}

async fn serve(
    server: &mut mockito::Server,
    addr: &str,
    scan: &str,
    status: usize,
    body: &str,
) -> mockito::Mock {
    server
        .mock("GET", path(addr, scan).as_str())
        .match_header("X-API-KEY", KEY)
        .with_status(status)
        .with_body(body)
        .create_async()
        .await
}

fn clear(v: Verdict) -> Screening {
    match v {
        Verdict::Clear(s) => s,
        other => panic!("expected clear, got {other:?}"),
    }
}

fn flagged(v: Verdict) -> Screening {
    match v {
        Verdict::Flagged(s) => s,
        other => panic!("expected flagged, got {other:?}"),
    }
}

fn unavailable(v: Verdict) -> anyhow::Error {
    match v {
        Verdict::Unavailable(e) => e,
        other => panic!("expected unavailable, got {other:?}"),
    }
}

#[tokio::test]
async fn lazarus_fails_quick_for_senders_and_deep_for_profiles() {
    let mut server = mockito::Server::new_async().await;
    let quick = fixture("lazarus-quick.json");
    let deep = fixture("lazarus-deep.json");
    serve(&mut server, LAZARUS, "quick-scan", 200, &quick).await;
    serve(&mut server, LAZARUS, "toxic-score", 200, &deep).await;
    let c = client(server.url());
    let s = flagged(c.address_verdict(LAZARUS).await);
    assert!((s.score - 100.0).abs() < f32::EPSILON);
    assert_eq!(s.raw.as_deref(), Some(quick.as_str()));
    assert_eq!(s.signals["scan"], "quick");
    let s = flagged(c.profile_verdict(LAZARUS).await);
    assert_eq!(s.raw.as_deref(), Some(deep.as_str()));
    assert_eq!(s.signals["traits"].as_array().unwrap().len(), 5);
}

#[tokio::test]
async fn ordinary_wallet_is_clear_on_quick_and_on_deep_background_noise() {
    let mut server = mockito::Server::new_async().await;
    serve(
        &mut server,
        VITALIK,
        "quick-scan",
        200,
        &fixture("probe-vitalik-quick.json"),
    )
    .await;
    serve(
        &mut server,
        VITALIK,
        "toxic-score",
        200,
        &fixture("vitalik-deep.json"),
    )
    .await;
    let c = client(server.url());
    assert!(clear(c.address_verdict(VITALIK).await).score.abs() < f32::EPSILON);
    let s = clear(c.profile_verdict(VITALIK).await);
    assert!((s.score - 0.2).abs() < 1e-6);
    assert_eq!(s.signals["traits"][0]["name"], "non_kyc_transfers");
}

#[tokio::test]
async fn fresh_address_without_data_is_clear() {
    let mut server = mockito::Server::new_async().await;
    serve(
        &mut server,
        FRESH,
        "quick-scan",
        200,
        &fixture("fresh-quick.json"),
    )
    .await;
    let s = clear(client(server.url()).address_verdict(FRESH).await);
    assert!(s.score.abs() < f32::EPSILON);
    assert_eq!(s.signals["traits"], serde_json::json!([]));
}

#[tokio::test]
async fn client_errors_and_5xx_are_unavailable_without_retry_and_never_carry_the_key() {
    let mut server = mockito::Server::new_async().await;
    let cases = [
        (LAZARUS, 400, fixture("invalid-quick.json")),
        (VITALIK, 403, fixture("nokey-403.json")),
        (FRESH, 503, "upstream down".to_owned()),
    ];
    for (addr, status, body) in &cases {
        let m = serve(&mut server, addr, "quick-scan", *status, body)
            .await
            .expect(1);
        let e = unavailable(client(server.url()).address_verdict(addr).await);
        assert!(!format!("{e:#}").contains(KEY));
        m.assert_async().await;
    }
}

#[tokio::test]
async fn rate_limit_does_not_sleep_or_block_others_and_is_retried_after_the_backoff() {
    let mut server = mockito::Server::new_async().await;
    let limited = server
        .mock("GET", path(LAZARUS, "quick-scan").as_str())
        .with_status(429)
        .with_header("Retry-After", "1")
        .expect(1)
        .create_async()
        .await;
    serve(
        &mut server,
        FRESH,
        "quick-scan",
        200,
        &fixture("fresh-quick.json"),
    )
    .await;
    let c = client(server.url());
    let start = Instant::now();
    for _ in 0..2 {
        let e = unavailable(c.address_verdict(LAZARUS).await);
        assert!(e.downcast_ref::<RateLimited>().is_some(), "{e:#}");
    }
    clear(c.address_verdict(FRESH).await);
    assert!(start.elapsed() < Duration::from_millis(500));
    limited.assert_async().await;
    tokio::time::sleep(Duration::from_millis(1100)).await;
    let ok = serve(
        &mut server,
        LAZARUS,
        "quick-scan",
        200,
        &fixture("lazarus-quick.json"),
    )
    .await;
    flagged(c.address_verdict(LAZARUS).await);
    ok.assert_async().await;
}

// The 429 after `retries_429` parked ones is a plain `Unavailable` (the provider-failing alert, as before
// #2444); the parked ones wait backoff_429·2ⁿ and are `RateLimited`, outside the alert.
#[tokio::test]
async fn rate_limit_past_its_retries_is_a_plain_unavailable() {
    let mut server = mockito::Server::new_async().await;
    let m = serve(&mut server, LAZARUS, "quick-scan", 429, "")
        .await
        .expect(3);
    let c = InterceptaClient::new(InterceptaSettings {
        base_url: server.url(),
        min_interval: Duration::ZERO,
        retries_429: 2,
        backoff_429: Duration::from_millis(50),
        ..defaults()
    });
    for wait in [50, 100] {
        let e = unavailable(c.address_verdict(LAZARUS).await);
        let r = e.downcast_ref::<RateLimited>().expect("rate limited");
        assert_eq!(r.0, Duration::from_millis(wait));
        tokio::time::sleep(r.0 + Duration::from_millis(20)).await;
    }
    let e = unavailable(c.address_verdict(LAZARUS).await);
    assert!(e.downcast_ref::<RateLimited>().is_none(), "{e:#}");
    assert!(format!("{e:#}").contains("429"), "{e:#}");
    m.assert_async().await;
}

#[tokio::test]
async fn timeout_is_unavailable() {
    let mut server = mockito::Server::new_async().await;
    server
        .mock("GET", path(FRESH, "quick-scan").as_str())
        .with_chunked_body(|_| {
            std::thread::sleep(Duration::from_millis(500));
            Ok(())
        })
        .create_async()
        .await;
    let c = InterceptaClient::new(InterceptaSettings {
        base_url: server.url(),
        timeout: Duration::from_millis(100),
        ..defaults()
    });
    let e = unavailable(c.address_verdict(FRESH).await);
    assert!(e.chain().any(|c| c
        .downcast_ref::<reqwest::Error>()
        .is_some_and(reqwest::Error::is_timeout)));
}

#[tokio::test]
async fn cache_serves_repeat_subjects_and_a_deep_result_covers_quick() {
    let mut server = mockito::Server::new_async().await;
    let quick = serve(
        &mut server,
        VITALIK,
        "quick-scan",
        200,
        &fixture("probe-vitalik-quick.json"),
    )
    .await
    .expect(1);
    let deep = serve(
        &mut server,
        VITALIK,
        "toxic-score",
        200,
        &fixture("vitalik-deep.json"),
    )
    .await
    .expect(1);
    let c = client(server.url());
    clear(c.address_verdict(VITALIK).await);
    clear(c.address_verdict(&VITALIK.to_lowercase()).await);
    clear(c.profile_verdict(VITALIK).await);
    clear(c.profile_verdict(VITALIK).await);
    let s = clear(c.address_verdict(VITALIK).await);
    assert_eq!(s.signals["scan"], "deep");
    quick.assert_async().await;
    deep.assert_async().await;
}

#[tokio::test]
async fn unavailable_is_not_cached() {
    let mut server = mockito::Server::new_async().await;
    let m = serve(&mut server, FRESH, "quick-scan", 503, "")
        .await
        .expect(2);
    let c = client(server.url());
    unavailable(c.address_verdict(FRESH).await);
    unavailable(c.address_verdict(FRESH).await);
    m.assert_async().await;
}

#[tokio::test]
async fn concurrent_screens_of_one_address_make_one_call() {
    let mut server = mockito::Server::new_async().await;
    let m = serve(
        &mut server,
        FRESH,
        "quick-scan",
        200,
        &fixture("fresh-quick.json"),
    )
    .await
    .expect(1);
    let c = client(server.url());
    let (a, b) = tokio::join!(c.address_verdict(FRESH), c.address_verdict(FRESH));
    clear(a);
    clear(b);
    m.assert_async().await;
}

#[tokio::test]
async fn quick_result_is_kept_when_the_escalated_deep_call_fails() {
    let mut server = mockito::Server::new_async().await;
    let quick = serve(
        &mut server,
        FRESH,
        "quick-scan",
        200,
        r#"{"toxicScore":30,"traits":[]}"#,
    )
    .await
    .expect(1);
    let down = serve(&mut server, FRESH, "toxic-score", 503, "")
        .await
        .expect(1);
    let c = client(server.url());
    unavailable(c.address_verdict(FRESH).await);
    down.assert_async().await;
    down.remove_async().await;
    serve(
        &mut server,
        FRESH,
        "toxic-score",
        200,
        &fixture("garantex-0c68-deep.json"),
    )
    .await;
    assert_eq!(
        flagged(c.address_verdict(FRESH).await).signals["scan"],
        "deep"
    );
    quick.assert_async().await;
}

#[tokio::test]
async fn quick_score_at_the_deep_scan_level_escalates_to_deep() {
    let mut server = mockito::Server::new_async().await;
    let body = r#"{"toxicScore":30,"traits":[]}"#;
    serve(&mut server, FRESH, "quick-scan", 200, body).await;
    let deep = serve(
        &mut server,
        FRESH,
        "toxic-score",
        200,
        &fixture("garantex-0c68-deep.json"),
    )
    .await
    .expect(1);
    let s = flagged(client(server.url()).address_verdict(FRESH).await);
    assert_eq!(s.signals["scan"], "deep");
    deep.assert_async().await;
}

#[tokio::test]
async fn calls_are_spaced_by_the_configured_rate() {
    let mut server = mockito::Server::new_async().await;
    for a in [VITALIK, FRESH, LAZARUS] {
        serve(
            &mut server,
            a,
            "quick-scan",
            200,
            &fixture("fresh-quick.json"),
        )
        .await;
    }
    let c = InterceptaClient::new(InterceptaSettings {
        base_url: server.url(),
        min_interval: Duration::from_millis(150),
        ..defaults()
    });
    let start = Instant::now();
    for a in [VITALIK, FRESH, LAZARUS] {
        clear(c.address_verdict(a).await);
    }
    assert!(start.elapsed() >= Duration::from_millis(300));
}

#[test]
fn score_at_threshold_fails_and_hard_fail_traits_fail_at_any_score() {
    let s = defaults();
    let map = |body: &str| s.map(false, body.to_owned()).unwrap().0;
    assert!(map(r#"{"toxicScore":70,"traits":[]}"#));
    assert!(!map(r#"{"toxicScore":69.99,"traits":[]}"#));
    for t in ["sanction_address", "known_scammer", "blacklist"] {
        let body = format!(r#"{{"toxicScore":0,"traits":[{{"risk":1,"name":"{t}"}}]}}"#);
        assert!(map(&body), "{t}");
    }
    assert!(!map(&fixture("vitalik-deep.json")));
    assert!(map(&fixture("garantex-0c68-deep.json")));
    assert!(s
        .map(false, r#"{"toxicScore":0,"traits":[{}]}"#.into())
        .is_err());
    assert!(s.map(false, fixture("nokey-403.json")).is_err());
}

#[test]
fn config_defaults_and_startup_failures() {
    let s = defaults();
    assert!((s.threshold - 70.0).abs() < f64::EPSILON);
    assert_eq!(s.timeout, Duration::from_secs(60));
    assert_eq!(
        s.hard_fail_traits,
        ["sanction_address", "known_scammer", "blacklist"]
    );
    let with = |k: &'static str, v: &'static str| {
        InterceptaSettings::parse(move |key| match key {
            "INTERCEPTA_API_KEY" => Some(KEY.to_owned()),
            _ if key == k => Some(v.to_owned()),
            _ => None,
        })
    };
    assert_eq!(
        with(
            "INTERCEPTA_HARD_FAIL_TRAITS",
            " sanction_address_communication "
        )
        .unwrap()
        .hard_fail_traits,
        ["sanction_address_communication"]
    );
    for blank in ["", "  "] {
        assert_eq!(
            with("INTERCEPTA_HARD_FAIL_TRAITS", blank)
                .unwrap()
                .hard_fail_traits,
            ["sanction_address", "known_scammer", "blacklist"]
        );
    }
    assert!(with("INTERCEPTA_HARD_FAIL_TRAITS", " , ").is_err());
    assert!(with("INTERCEPTA_HARD_FAIL_TRAITS", "sanction_address,sanctions").is_err());
    assert!(with("INTERCEPTA_SCORE_THRESHOLD", "high").is_err());
    assert!(with("INTERCEPTA_REQUESTS_PER_MINUTE", "0").is_err());
    assert!(with("INTERCEPTA_REQUESTS_PER_MINUTE", "1e-300").is_err());
    assert!(with("INTERCEPTA_CACHE_SECS", "1e30").is_err());
    assert!(with("INTERCEPTA_TIMEOUT_SECS", "-1").is_err());
    assert!(InterceptaSettings::parse(|_| None).is_err());
    assert!(with("INTERCEPTA_STELLAR_QUERY", "chainId=stellar").is_err());
    assert!(with("INTERCEPTA_STELLAR_QUERY", " ").is_ok());
}

fn account() -> String {
    ed25519::PublicKey([7; 32]).to_string().as_str().to_owned()
}

async fn serve_stellar_at(
    server: &mut mockito::Server,
    addr: &str,
    scan: &str,
    status: usize,
    fixture_name: &str,
) -> mockito::Mock {
    server
        .mock(
            "GET",
            format!("/v2/extension/stellar/account/{addr}/{scan}").as_str(),
        )
        .match_query(Matcher::Exact(String::new()))
        .match_header("X-API-KEY", KEY)
        .with_status(status)
        .with_body(fixture(fixture_name))
        .expect(1)
        .create_async()
        .await
}

async fn serve_stellar(
    server: &mut mockito::Server,
    scan: &str,
    fixture_name: &str,
) -> mockito::Mock {
    serve_stellar_at(server, &account(), scan, 200, fixture_name).await
}

#[tokio::test]
async fn stellar_recorded_scam_fails_on_known_scammer_and_keeps_the_details() {
    let mut server = mockito::Server::new_async().await;
    let scam = "GA223OFHVKVAH2NBXP4AURJRVJTSOVHGBMKJNL6GRJWNN4SARVGSITYG";
    let m = serve_stellar_at(
        &mut server,
        scam,
        "quick-scan",
        200,
        "stellar-quick-scam.json",
    )
    .await;
    let c = client(server.url()).for_chain(ChainKind::Stellar);
    let s = flagged(c.address_verdict(scam).await);
    assert_eq!(s.signals["traits"][0]["name"], "known_scammer");
    assert_eq!(s.signals["details"]["address"], scam);
    assert_eq!(s.signals["details"]["balances"][0]["address"], "native");
    assert_eq!(
        s.raw.as_deref(),
        Some(fixture("stellar-quick-scam.json").as_str())
    );
    m.assert_async().await;
}

#[tokio::test]
async fn stellar_guide_400_and_503_bodies_are_unavailable_and_not_cached() {
    let mut server = mockito::Server::new_async().await;
    let c = client(server.url()).for_chain(ChainKind::Stellar);
    let lookup = fixture("stellar-guide-503.json");
    let screening = lookup.replace("ADDRESS_LOOKUP_FAILED", "ADDRESS_SCREENING_FAILED");
    assert_ne!(lookup, screening);
    for (status, body) in [
        (400, fixture("stellar-guide-400.json")),
        (503, lookup),
        (503, screening),
    ] {
        for scan in ["quick-scan", "deep-scan"] {
            let m = server
                .mock(
                    "GET",
                    format!("/v2/extension/stellar/account/{}/{scan}", account()).as_str(),
                )
                .match_query(Matcher::Exact(String::new()))
                .match_header("X-API-KEY", KEY)
                .with_status(status)
                .with_body(&body)
                .expect(1)
                .create_async()
                .await;
            let v = if scan == "deep-scan" {
                c.profile_verdict(&account()).await
            } else {
                c.address_verdict(&account()).await
            };
            assert!(format!("{:#}", unavailable(v)).contains(&status.to_string()));
            m.assert_async().await;
            m.remove_async().await;
        }
    }
}

async fn guide_screening(addr: &str, scan: &str, name: &str) -> Verdict {
    let mut server = mockito::Server::new_async().await;
    let m = serve_stellar_at(&mut server, addr, scan, 200, name).await;
    let c = client(server.url()).for_chain(ChainKind::Stellar);
    let v = if scan == "deep-scan" {
        c.profile_verdict(addr).await
    } else {
        c.address_verdict(addr).await
    };
    m.assert_async().await;
    v
}

#[tokio::test]
async fn stellar_guide_account_with_balances_is_clear_and_keeps_them() {
    let addr = "GAUA7XL5K54CC2DDGP77FJ2YBHRJLT36CPZDXWPM6MP7MANOGG77PNJU";
    let name = "stellar-guide-account-balances.json";
    let s = clear(guide_screening(addr, "quick-scan", name).await);
    assert!(s.score.abs() < f32::EPSILON);
    assert_eq!(s.signals["scan"], "quick");
    assert_eq!(s.signals["details"]["address"], addr);
    let symbols: Vec<_> = s.signals["details"]["balances"]
        .as_array()
        .unwrap()
        .iter()
        .map(|b| b["symbol"].as_str().unwrap())
        .collect();
    assert_eq!(symbols, ["XLM", "USDC", "EURC"]);
    assert_eq!(s.raw.as_deref(), Some(fixture(name).as_str()));
}

#[tokio::test]
async fn stellar_guide_scam_deep_scan_fails_on_known_scammer() {
    let addr = "GA223OFHVKVAH2NBXP4AURJRVJTSOVHGBMKJNL6GRJWNN4SARVGSITYG";
    let name = "stellar-guide-scam-deep.json";
    let s = flagged(guide_screening(addr, "deep-scan", name).await);
    assert!((s.score - 100.0).abs() < f32::EPSILON);
    assert_eq!(s.signals["scan"], "deep");
    assert_eq!(s.signals["traits"][0]["name"], "known_scammer");
    assert_eq!(s.signals["details"]["address"], addr);
    assert_eq!(s.raw.as_deref(), Some(fixture(name).as_str()));
}

#[tokio::test]
async fn stellar_guide_usdc_contract_is_screened_as_is_and_keeps_its_asset() {
    let addr = "CCW67TSZV3SSS2HXMBQ5JFGCKJNXKZM7UQUWUZPUTHXSTZLEO7SJMI75";
    let s = clear(guide_screening(addr, "quick-scan", "stellar-guide-usdc-contract.json").await);
    assert_eq!(s.signals["details"]["type"], "contract");
    assert_eq!(s.signals["details"]["address"], addr);
    assert_eq!(s.signals["details"]["asset"]["code"], "USDC");
}

#[tokio::test]
async fn stellar_guide_account_that_does_not_exist_is_clear_with_exists_false() {
    let addr = "GBIP5DF4EESAZVTBXTKNS3GNWCVDMJRP3WMFXMKBWT3PYLMBEOMUH37I";
    let s = clear(guide_screening(addr, "quick-scan", "stellar-guide-not-exists.json").await);
    assert_eq!(s.signals["details"]["exists"], false);
    assert_eq!(s.signals["details"]["address"], addr);
}

#[tokio::test]
async fn stellar_guide_muxed_account_is_screened_as_its_account_and_keeps_the_muxed_id() {
    let account = "GAHK7EEG2WWHVKDNT4CEQFZGKF2LGDSW2IVM4S5DP42RBW3K6BTODB4A";
    let muxed = ed25519::MuxedAccount {
        ed25519: ed25519::PublicKey::from_string(account).unwrap().0,
        id: 123_456_789,
    }
    .to_string()
    .as_str()
    .to_owned();
    assert!(muxed.starts_with('M'));
    let mut server = mockito::Server::new_async().await;
    let m = serve_stellar_at(
        &mut server,
        account,
        "quick-scan",
        200,
        "stellar-guide-muxed.json",
    )
    .await;
    let c = client(server.url()).for_chain(ChainKind::Stellar);
    let s = clear(c.address_verdict(&muxed).await);
    assert_eq!(s.signals["details"]["address"], account);
    assert_eq!(s.signals["details"]["muxedId"], "123456789");
    assert_eq!(c.profile_address(&muxed), account);
    m.assert_async().await;
}

#[tokio::test]
async fn stellar_contracts_are_screened_as_is() {
    let mut server = mockito::Server::new_async().await;
    let contract = Contract([7; 32]).to_string().as_str().to_owned();
    let m = serve_stellar_at(
        &mut server,
        &contract,
        "deep-scan",
        200,
        "synthetic-stellar-clear.json",
    )
    .await;
    let c = client(server.url()).for_chain(ChainKind::Stellar);
    clear(c.profile_verdict(&contract).await);
    assert_eq!(c.profile_address(&contract), contract);
    m.assert_async().await;
}

#[tokio::test]
async fn stellar_accounts_are_screened_on_the_stellar_path_and_muxed_as_their_account() {
    let mut server = mockito::Server::new_async().await;
    let quick = serve_stellar(&mut server, "quick-scan", "synthetic-stellar-clear.json").await;
    let deep = serve_stellar(&mut server, "deep-scan", "synthetic-stellar-flagged.json").await;
    let c = client(server.url()).for_chain(ChainKind::Stellar);
    let muxed = ed25519::MuxedAccount {
        ed25519: [7; 32],
        id: 42,
    }
    .to_string()
    .as_str()
    .to_owned();
    let s = clear(c.address_verdict(&muxed).await);
    assert!((s.score - 0.2).abs() < 1e-6);
    let s = flagged(c.profile_verdict(&account()).await);
    assert_eq!(s.signals["traits"][0]["name"], "sanction_address");
    assert_eq!(c.profile_address(&muxed), account());
    quick.assert_async().await;
    deep.assert_async().await;
}

#[tokio::test]
async fn unscreenable_stellar_addresses_are_unavailable_without_a_call() {
    let mut server = mockito::Server::new_async().await;
    let any = server
        .mock("GET", Matcher::Any)
        .expect(0)
        .create_async()
        .await;
    let c = client(server.url()).for_chain(ChainKind::Stellar);
    for a in [
        account().to_lowercase(),
        LAZARUS.to_owned(),
        "alice*example.com".to_owned(),
    ] {
        unavailable(c.address_verdict(&a).await);
    }
    unavailable(client(server.url()).address_verdict(&account()).await);
    any.assert_async().await;
}

#[tokio::test]
async fn evm_calls_send_no_network_parameter() {
    let mut server = mockito::Server::new_async().await;
    let m = server
        .mock("GET", path(FRESH, "quick-scan").as_str())
        .match_query(Matcher::Exact(String::new()))
        .with_body(fixture("fresh-quick.json"))
        .expect(1)
        .create_async()
        .await;
    let c = client(server.url())
        .for_chain(ChainKind::Stellar)
        .for_chain(ChainKind::Evm);
    clear(c.address_verdict(FRESH).await);
    m.assert_async().await;
}
