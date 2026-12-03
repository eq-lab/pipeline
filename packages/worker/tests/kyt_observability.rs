// KYT backlog age and provider error classes (#2262).
// spec: docs/RELIABILITY.md#kyt-screening-alerts
use pipeline_worker::relayer::kyt_check::{backlog_age_secs, error_class};

#[test]
fn backlog_age_is_zero_when_empty_and_never_negative() {
    assert_eq!(backlog_age_secs(None, 1_000), 0);
    assert_eq!(backlog_age_secs(Some(400), 1_000), 600);
    assert_eq!(backlog_age_secs(Some(1_100), 1_000), 0);
}

#[test]
fn errors_are_classified() {
    assert_eq!(
        error_class(&anyhow::anyhow!("provider said no")),
        "provider"
    );
    let decode = serde_json::from_str::<u8>("not json").unwrap_err();
    assert_eq!(error_class(&decode.into()), "decode");
    let db = anyhow::Error::from(sqlx::Error::PoolTimedOut).context("store");
    assert_eq!(error_class(&db), "db");
    let pending = shared::kyt::NotIndexedYet(std::time::Duration::from_secs(30));
    assert_eq!(error_class(&pending.into()), "not_indexed");
    // The 429 keeps the vendor's text as context, as the Intercepta client returns it (#2444).
    let limited = anyhow::Error::from(shared::kyt::RateLimited(std::time::Duration::from_secs(15)))
        .context("Intercepta quick-scan returned 429 Too Many Requests");
    assert_eq!(error_class(&limited), "rate_limited");
}
