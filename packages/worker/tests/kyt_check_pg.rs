// spec: docs/RELIABILITY.md § DB-backed integration tests; docs/superpowers/specs/2026-12-02-aml-kyt-providers-design.md
use pipeline_worker::relayer::kyt_check::phase_check_kyt;
use serde_json::{json, Value};
use shared::kyc_repo::KycRepo;
use shared::kyt::{AmlProvider, KytProvider, Permanent, ScreeningProvider, Verdict};
use sqlx::PgPool;
use std::sync::atomic::{AtomicUsize, Ordering};

const RESCREEN: i64 = 30 * 24 * 3600;

struct Fake;

static GONE_CALLS: AtomicUsize = AtomicUsize::new(0);

fn verdict(key: &str) -> Verdict {
    scored(key, 0.1)
}

fn scored(key: &str, clear_score: f32) -> Verdict {
    if key.contains("err") {
        return Verdict::Unavailable(anyhow::anyhow!("provider down"));
    }
    if key.contains("gone") {
        GONE_CALLS.fetch_add(1, Ordering::SeqCst);
        return Verdict::Unavailable(anyhow::anyhow!(Permanent).context("422"));
    }
    let risky = key.contains("risky");
    Verdict::new(
        if risky { 0.9 } else { clear_score },
        json!({ "k": key }),
        risky,
    )
}

impl ScreeningProvider for Fake {
    fn name(&self) -> &'static str {
        "fake"
    }
    fn profile_address(&self, sender: &str) -> String {
        sender.to_lowercase()
    }
}

#[async_trait::async_trait]
impl AmlProvider for Fake {
    async fn address_verdict(&self, address: &str) -> Verdict {
        verdict(address)
    }

    async fn profile_verdict(&self, address: &str) -> Verdict {
        scored(address, 0.3)
    }
}

#[async_trait::async_trait]
impl KytProvider for Fake {
    async fn deposit_verdict(&self, tx_hash: &str, _sender: &str) -> Verdict {
        verdict(tx_hash)
    }
}

fn unique(tag: &str) -> String {
    format!(
        "0x{tag}{:016x}{:016x}",
        rand::random::<u64>(),
        rand::random::<u64>()
    )
}

async fn profile(pool: &PgPool, chain: i64, wallet: &str) {
    sqlx::query("INSERT INTO lp_profiles (chain_id, wallet_address) VALUES ($1, $2)")
        .bind(chain)
        .bind(wallet)
        .execute(pool)
        .await
        .unwrap();
}

async fn log(pool: &PgPool, chain: i64, event: &str, tx_hash: &str, params: Value) -> i64 {
    sqlx::query_scalar(
        "INSERT INTO contract_logs (chain_id, contract_address, event_name, block_number, tx_hash, \
         log_index, block_timestamp, params) VALUES ($1, $2, $3, 1, $2, 0, 0, $4) RETURNING id",
    )
    .bind(chain)
    .bind(tx_hash)
    .bind(event)
    .bind(params)
    .fetch_one(pool)
    .await
    .unwrap()
}

async fn profile_state(
    pool: &PgPool,
    chain: i64,
    wallet: &str,
) -> (Option<i16>, Option<f32>, bool) {
    sqlx::query_as(
        "SELECT kyt_status, kyt_address_risk, kyt_screened_at IS NOT NULL FROM lp_profiles \
         WHERE chain_id = $1 AND wallet_address = $2",
    )
    .bind(chain)
    .bind(wallet)
    .fetch_one(pool)
    .await
    .unwrap()
}

async fn log_state(pool: &PgPool, id: i64) -> (Option<i16>, Option<f32>, Option<f32>, bool) {
    sqlx::query_as(
        "SELECT kyt_status, kyt_tx_risk, kyt_sender_risk, kyt_screened_at IS NOT NULL FROM contract_logs WHERE id = $1",
    )
    .bind(id)
    .fetch_one(pool)
    .await
    .unwrap()
}

#[tokio::test]
async fn phase_check_kyt_writes_screenings_and_marks_the_sender_of_a_failed_transfer() {
    let Ok(url) = std::env::var("PIPELINE_PG_TEST_URL") else {
        return;
    };
    let pool = PgPool::connect(&url).await.unwrap();
    shared::migrations::run(&pool, Some(1)).await.unwrap();
    let repo = KycRepo::new(pool.clone());
    let p = &pool;
    let c = rand::random::<u32>() as i64 + 1_000_000;

    let (depositor, risky, flaky, withdrawer, contract) = (
        unique(""),
        unique("risky"),
        unique("err"),
        unique(""),
        unique(""),
    );
    for w in [&depositor, &risky, &flaky, &contract] {
        profile(p, c, w).await;
    }
    let shouting = format!("0x{}", depositor[2..].to_uppercase());
    let failed_dep = log(
        p,
        c,
        "DepositRequested",
        &unique("risky"),
        json!({ "user": shouting }),
    )
    .await;
    let clear_wd = log(
        p,
        c,
        "WithdrawalRequested",
        &unique(""),
        json!({ "withdrawer": withdrawer }),
    )
    .await;
    let erroring = log(
        p,
        c,
        "DepositRequested",
        &unique("err"),
        json!({ "user": depositor }),
    )
    .await;
    let risky_dep = log(
        p,
        c,
        "DepositRequested",
        &unique(""),
        json!({ "user": risky }),
    )
    .await;
    let unavailable_dep = log(
        p,
        c,
        "DepositRequested",
        &unique(""),
        json!({ "user": flaky }),
    )
    .await;
    let no_sender = log(p, c, "DepositRequested", &unique(""), json!({})).await;
    let review = log(
        p,
        c,
        "DepositRequested",
        &unique("gone"),
        json!({ "user": contract }),
    )
    .await;

    phase_check_kyt(&Fake, &Fake, &repo, c, i64::MAX, RESCREEN).await;
    phase_check_kyt(&Fake, &Fake, &repo, c, i64::MAX, RESCREEN).await;

    assert_eq!(GONE_CALLS.load(Ordering::SeqCst), 1);
    assert_eq!(log_state(p, review).await, (Some(3), None, None, true));
    assert_eq!(
        profile_state(p, c, &contract).await,
        (Some(1), Some(0.3), true)
    );

    assert_eq!(
        profile_state(p, c, &depositor).await,
        (Some(2), Some(0.3), true)
    );
    assert_eq!(
        profile_state(p, c, &risky).await,
        (Some(2), Some(0.9), true)
    );
    assert_eq!(profile_state(p, c, &flaky).await, (None, None, false));
    assert_eq!(
        log_state(p, failed_dep).await,
        (Some(2), Some(0.9), None, true)
    );
    assert_eq!(
        log_state(p, clear_wd).await,
        (Some(1), None, Some(0.3), true)
    );
    assert_eq!(
        log_state(p, risky_dep).await,
        (Some(2), None, Some(0.9), true)
    );
    assert_eq!(
        log_state(p, unavailable_dep).await,
        (None, None, None, false)
    );
    assert_eq!(log_state(p, erroring).await, (None, None, None, false));
    assert_eq!(log_state(p, no_sender).await, (None, None, None, false));

    let mut records: Vec<String> = sqlx::query_scalar(
        "SELECT concat_ws(' ', s.check_kind, s.provider, COALESCE(l.id::text, s.subject), \
         s.outcome, s.score, s.error_class) FROM screenings s \
         LEFT JOIN contract_logs l ON l.chain_id = s.chain_id AND l.tx_hash = s.subject \
         WHERE s.chain_id = $1",
    )
    .bind(c)
    .fetch_all(p)
    .await
    .unwrap();
    records.sort();
    let mut expected = vec![
        format!("aml fake {depositor} clear 0.3"),
        format!("aml fake {risky} flagged 0.9"),
        format!("aml fake {flaky} unavailable provider"),
        format!("aml fake {depositor} clear 0.3"),
        format!("aml fake {withdrawer} clear 0.3"),
        format!("kyt fake {failed_dep} flagged 0.9"),
        format!("kyt fake {erroring} unavailable provider"),
        format!("aml fake {contract} clear 0.3"),
        format!("kyt fake {review} unavailable permanent"),
    ];
    expected.sort();
    assert_eq!(records, expected);
}

const CLEAR: u8 = 0;
const DOWN: u8 = 1;
const FLAGGED: u8 = 2;

// An AML provider whose verdict on every address follows `mode`, and a KYT provider that counts
// its calls, so a test can change the address verdict between ticks (#2459).
struct Turning {
    mode: std::sync::atomic::AtomicU8,
    kyt_calls: AtomicUsize,
}

impl Turning {
    fn set(&self, mode: u8) {
        self.mode.store(mode, Ordering::SeqCst);
    }
    fn kyt_calls(&self) -> usize {
        self.kyt_calls.load(Ordering::SeqCst)
    }
}

impl ScreeningProvider for Turning {
    fn name(&self) -> &'static str {
        "turning"
    }
    fn profile_address(&self, sender: &str) -> String {
        sender.to_lowercase()
    }
}

#[async_trait::async_trait]
impl AmlProvider for Turning {
    async fn address_verdict(&self, address: &str) -> Verdict {
        self.profile_verdict(address).await
    }

    async fn profile_verdict(&self, _address: &str) -> Verdict {
        match self.mode.load(Ordering::SeqCst) {
            DOWN => Verdict::Unavailable(anyhow::anyhow!("provider down")),
            FLAGGED => Verdict::new(0.9, json!({}), true),
            _ => Verdict::new(0.2, json!({}), false),
        }
    }
}

#[async_trait::async_trait]
impl KytProvider for Turning {
    async fn deposit_verdict(&self, _tx_hash: &str, _sender: &str) -> Verdict {
        self.kyt_calls.fetch_add(1, Ordering::SeqCst);
        Verdict::new(0.1, json!({}), false)
    }
}

#[tokio::test]
async fn every_deposit_screens_the_address_first_and_skips_kyt_unless_it_is_clear() {
    let Ok(url) = std::env::var("PIPELINE_PG_TEST_URL") else {
        return;
    };
    let pool = PgPool::connect(&url).await.unwrap();
    shared::migrations::run(&pool, Some(1)).await.unwrap();
    let repo = KycRepo::new(pool.clone());
    let p = &pool;
    let c = rand::random::<u32>() as i64 + 5_000_000;
    let lp = unique("");
    profile(p, c, &lp).await;
    let provider = Turning {
        mode: std::sync::atomic::AtomicU8::new(CLEAR),
        kyt_calls: AtomicUsize::new(0),
    };
    let tick = || phase_check_kyt(&provider, &provider, &repo, c, i64::MAX, RESCREEN);

    // Clear address: the deposit transaction goes to KYT.
    let first = log(p, c, "DepositRequested", &unique(""), json!({ "user": lp })).await;
    tick().await;
    assert_eq!(provider.kyt_calls(), 1);
    assert_eq!(log_state(p, first).await, (Some(1), Some(0.1), None, true));
    assert_eq!(profile_state(p, c, &lp).await, (Some(1), Some(0.2), true));

    // Address screening unavailable: the second deposit stays unscreened, no KYT call.
    let second = log(p, c, "DepositRequested", &unique(""), json!({ "user": lp })).await;
    provider.set(DOWN);
    tick().await;
    assert_eq!(provider.kyt_calls(), 1);
    assert_eq!(log_state(p, second).await, (None, None, None, false));
    assert_eq!(profile_state(p, c, &lp).await, (Some(1), Some(0.2), true));

    // The address has turned flagged by the retry: the second deposit is flagged without a KYT
    // call, and the profile, already screened, goes to 2.
    provider.set(FLAGGED);
    tick().await;
    assert_eq!(provider.kyt_calls(), 1);
    assert_eq!(log_state(p, second).await, (Some(2), None, Some(0.9), true));
    assert_eq!(log_state(p, first).await, (Some(1), Some(0.1), None, true));
    assert_eq!(profile_state(p, c, &lp).await, (Some(2), Some(0.9), true));

    // A clear address later does not lower the profile back to 1.
    let third = log(p, c, "DepositRequested", &unique(""), json!({ "user": lp })).await;
    provider.set(CLEAR);
    tick().await;
    assert_eq!(provider.kyt_calls(), 2);
    assert_eq!(log_state(p, third).await, (Some(1), Some(0.1), None, true));
    assert_eq!(profile_state(p, c, &lp).await, (Some(2), Some(0.2), true));
}

#[tokio::test]
async fn a_new_profiles_first_deposit_screens_its_address_once() {
    let Ok(url) = std::env::var("PIPELINE_PG_TEST_URL") else {
        return;
    };
    let pool = PgPool::connect(&url).await.unwrap();
    shared::migrations::run(&pool, Some(1)).await.unwrap();
    let repo = KycRepo::new(pool.clone());
    let p = &pool;
    let c = rand::random::<u32>() as i64 + 5_000_000;
    let lp = unique("");
    profile(p, c, &lp).await;
    let provider = Turning {
        mode: std::sync::atomic::AtomicU8::new(CLEAR),
        kyt_calls: AtomicUsize::new(0),
    };
    let id = log(p, c, "DepositRequested", &unique(""), json!({ "user": lp })).await;
    phase_check_kyt(&provider, &provider, &repo, c, i64::MAX, RESCREEN).await;
    assert_eq!(log_state(p, id).await, (Some(1), Some(0.1), None, true));
    assert_eq!(provider.kyt_calls(), 1);
    let aml_rows: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM screenings WHERE chain_id = $1 AND check_kind = 'aml' AND subject = $2",
    )
    .bind(c)
    .bind(&lp)
    .fetch_one(p)
    .await
    .unwrap();
    assert_eq!(aml_rows, 1);
}

// #2484: a sender screened in an earlier tick with several deposits and withdrawals in one tick
// gets one address screening in that tick, not one per transfer.
#[tokio::test]
async fn a_repeat_sender_is_screened_once_per_tick() {
    let Ok(url) = std::env::var("PIPELINE_PG_TEST_URL") else {
        return;
    };
    let pool = PgPool::connect(&url).await.unwrap();
    shared::migrations::run(&pool, Some(1)).await.unwrap();
    let repo = KycRepo::new(pool.clone());
    let p = &pool;
    let c = rand::random::<u32>() as i64 + 17_000_000;
    let lp = unique("");
    profile(p, c, &lp).await;
    let provider = Turning {
        mode: std::sync::atomic::AtomicU8::new(CLEAR),
        kyt_calls: AtomicUsize::new(0),
    };
    let tick = || phase_check_kyt(&provider, &provider, &repo, c, i64::MAX, RESCREEN);
    let aml_rows = || async {
        sqlx::query_scalar::<_, i64>(
            "SELECT count(*) FROM screenings WHERE chain_id = $1 AND check_kind = 'aml' AND subject = $2",
        )
        .bind(c)
        .bind(&lp)
        .fetch_one(p)
        .await
        .unwrap()
    };

    tick().await;
    assert_eq!(profile_state(p, c, &lp).await, (Some(1), Some(0.2), true));
    assert_eq!(aml_rows().await, 1);

    let mut ids = Vec::new();
    for _ in 0..2 {
        ids.push(log(p, c, "DepositRequested", &unique(""), json!({ "user": lp })).await);
        ids.push(
            log(
                p,
                c,
                "WithdrawalRequested",
                &unique(""),
                json!({ "withdrawer": lp }),
            )
            .await,
        );
    }
    tick().await;
    for id in ids {
        assert!(log_state(p, id).await.3);
    }
    assert_eq!(provider.kyt_calls(), 2);
    assert_eq!(aml_rows().await, 2);
}

// #2459: a withdrawal screens its sender's address (deep) every time and never calls KYT; a
// flagged sender flags the withdrawal and the profile, an unavailable one leaves it for next tick.
#[tokio::test]
async fn every_withdrawal_screens_the_sender_address_and_a_flagged_one_fails_the_profile() {
    let Ok(url) = std::env::var("PIPELINE_PG_TEST_URL") else {
        return;
    };
    let pool = PgPool::connect(&url).await.unwrap();
    shared::migrations::run(&pool, Some(1)).await.unwrap();
    let repo = KycRepo::new(pool.clone());
    let p = &pool;
    let c = rand::random::<u32>() as i64 + 9_000_000;
    let lp = unique("");
    profile(p, c, &lp).await;
    let provider = Turning {
        mode: std::sync::atomic::AtomicU8::new(CLEAR),
        kyt_calls: AtomicUsize::new(0),
    };
    let tick = || phase_check_kyt(&provider, &provider, &repo, c, i64::MAX, RESCREEN);
    let params = json!({ "withdrawer": lp });

    let first = log(p, c, "WithdrawalRequested", &unique(""), params.clone()).await;
    tick().await;
    assert_eq!(log_state(p, first).await, (Some(1), None, Some(0.2), true));
    assert_eq!(profile_state(p, c, &lp).await.0, Some(1));

    let second = log(p, c, "WithdrawalRequested", &unique(""), params).await;
    provider.set(DOWN);
    tick().await;
    assert_eq!(log_state(p, second).await, (None, None, None, false));
    assert_eq!(profile_state(p, c, &lp).await.0, Some(1));

    provider.set(FLAGGED);
    tick().await;
    assert_eq!(log_state(p, second).await, (Some(2), None, Some(0.9), true));
    assert_eq!(log_state(p, first).await, (Some(1), None, Some(0.2), true));
    assert_eq!(profile_state(p, c, &lp).await, (Some(2), Some(0.9), true));
    assert_eq!(provider.kyt_calls(), 0);

    provider.set(CLEAR);
    log(
        p,
        c,
        "WithdrawalRequested",
        &unique(""),
        json!({ "withdrawer": lp }),
    )
    .await;
    tick().await;
    assert_eq!(profile_state(p, c, &lp).await.1, Some(0.2));
}

async fn backdate_screening(pool: &PgPool, chain: i64, wallet: &str, days: i32) {
    sqlx::query(
        "UPDATE lp_profiles SET kyt_screened_at = NOW() - make_interval(days => $3) \
         WHERE chain_id = $1 AND wallet_address = $2",
    )
    .bind(chain)
    .bind(wallet)
    .bind(days)
    .execute(pool)
    .await
    .unwrap();
}

// #2353: a passive profile (no transfers) is screened again once its last screening is older
// than the rescreen interval; a flagged result fails it, and a failed profile is not re-screened.
#[tokio::test]
async fn a_passive_profile_is_rescreened_after_the_interval_and_a_flagged_result_fails_it() {
    let Ok(url) = std::env::var("PIPELINE_PG_TEST_URL") else {
        return;
    };
    let pool = PgPool::connect(&url).await.unwrap();
    shared::migrations::run(&pool, Some(1)).await.unwrap();
    let repo = KycRepo::new(pool.clone());
    let p = &pool;
    let c = rand::random::<u32>() as i64 + 13_000_000;
    let lp = unique("");
    profile(p, c, &lp).await;
    let provider = Turning {
        mode: std::sync::atomic::AtomicU8::new(CLEAR),
        kyt_calls: AtomicUsize::new(0),
    };
    let tick = || phase_check_kyt(&provider, &provider, &repo, c, i64::MAX, RESCREEN);

    tick().await;
    assert_eq!(profile_state(p, c, &lp).await, (Some(1), Some(0.2), true));

    // Inside the interval the passive profile is not screened again.
    provider.set(FLAGGED);
    backdate_screening(p, c, &lp, 29).await;
    tick().await;
    assert_eq!(profile_state(p, c, &lp).await, (Some(1), Some(0.2), true));

    // Past the interval it is, and the flagged verdict fails it.
    backdate_screening(p, c, &lp, 31).await;
    tick().await;
    assert_eq!(profile_state(p, c, &lp).await, (Some(2), Some(0.9), true));

    // A failed profile is never re-screened, however old its screening.
    provider.set(CLEAR);
    backdate_screening(p, c, &lp, 365).await;
    tick().await;
    assert_eq!(profile_state(p, c, &lp).await, (Some(2), Some(0.9), true));
    assert_eq!(provider.kyt_calls(), 0);
}

#[tokio::test]
async fn a_permanent_unavailable_is_recorded_after_a_transient_one_but_repeats_collapse() {
    let Ok(url) = std::env::var("PIPELINE_PG_TEST_URL") else {
        return;
    };
    let pool = PgPool::connect(&url).await.unwrap();
    shared::migrations::run(&pool, Some(1)).await.unwrap();
    let repo = KycRepo::new(pool.clone());
    let chain = 2_436_000 + i64::from(rand::random::<u16>());
    let subject = unique("a1");
    for class in ["provider", "provider", "permanent", "permanent"] {
        let record = shared::kyc_repo::ScreeningRecord {
            check_kind: "kyt",
            provider: "fake",
            chain_id: chain,
            subject: &subject,
            error_class: Some(class),
        };
        repo.record_screening(&record, &Verdict::Unavailable(anyhow::anyhow!("x")))
            .await
            .unwrap();
    }
    let classes: Vec<String> =
        sqlx::query_scalar("SELECT error_class FROM screenings WHERE chain_id = $1 ORDER BY id")
            .bind(chain)
            .fetch_all(&pool)
            .await
            .unwrap();
    assert_eq!(classes, ["provider", "permanent"]);
}
