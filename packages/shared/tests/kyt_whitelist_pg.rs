// spec: docs/RELIABILITY.md § DB-backed integration tests; docs/design-docs/multi-chain-kyc-sharding.md
use chrono::{DateTime, Utc};
use serde_json::{json, Value};
use shared::chains::ChainKind;
use shared::kyc_repo::{
    disallow_candidates_sql, KycRepo, KytTransferResult, ScreeningRecord, WhitelistCandidate,
};
use shared::kyt::Verdict;
use sqlx::PgPool;
use uuid::Uuid;

async fn pool() -> Option<PgPool> {
    let url = std::env::var("PIPELINE_PG_TEST_URL").ok()?;
    let pool = PgPool::connect(&url).await.unwrap();
    shared::migrations::run(&pool, Some(1)).await.unwrap();
    Some(pool)
}

fn chain() -> i64 {
    (Uuid::new_v4().as_u128() % 1_000_000_000_000) as i64 + 1_000_000
}

fn stellar() -> String {
    format!("G{}", Uuid::new_v4().simple().to_string().to_uppercase())
}

fn evm() -> String {
    format!("0x{}", Uuid::new_v4().simple())
}

fn wallets(rows: Vec<WhitelistCandidate>) -> Vec<String> {
    rows.into_iter().map(|r| r.wallet_address).collect()
}

fn sorted<T: Ord>(mut v: Vec<T>) -> Vec<T> {
    v.sort();
    v
}

async fn profile(
    pool: &PgPool,
    chain: i64,
    wallet: String,
    kyt: Option<i16>,
    sumsub_green: bool,
    allowed: bool,
) -> String {
    sqlx::query(
        "INSERT INTO lp_profiles (chain_id, wallet_address, kyt_status, sumsub_kyc_status, \
         sumsub_review_status, sumsub_aml_status, on_chain_allowed) VALUES ($1, $2, $3, $4, $4, $4, $5)",
    )
    .bind(chain)
    .bind(&wallet)
    .bind(kyt)
    .bind(if sumsub_green { 2i16 } else { 1i16 })
    .bind(allowed)
    .execute(pool)
    .await
    .unwrap();
    wallet
}

async fn age(pool: &PgPool, chain: i64, wallet: &str, created: i64, screened: bool) {
    sqlx::query(
        "UPDATE lp_profiles SET created_at = to_timestamp($3::bigint), \
         kyt_screened_at = CASE WHEN $4 THEN NOW() END WHERE chain_id = $1 AND wallet_address = $2",
    )
    .bind(chain)
    .bind(wallet)
    .bind(created)
    .bind(screened)
    .execute(pool)
    .await
    .unwrap();
}

async fn log(
    pool: &PgPool,
    chain: i64,
    event: &str,
    params: Value,
    kyt: Option<i16>,
    ts: i64,
) -> i64 {
    sqlx::query_scalar(
        "INSERT INTO contract_logs (chain_id, contract_address, event_name, block_number, tx_hash, \
         log_index, block_timestamp, params, kyt_status) VALUES ($1, $2, $3, 1, $2, 0, $4, $5, $6) RETURNING id",
    )
    .bind(chain)
    .bind(Uuid::new_v4().to_string())
    .bind(event)
    .bind(ts)
    .bind(params)
    .bind(kyt)
    .fetch_one(pool)
    .await
    .unwrap()
}

async fn deposit(pool: &PgPool, chain: i64, user: &str, kyt: Option<i16>) {
    log(
        pool,
        chain,
        "DepositRequested",
        json!({ "user": user }),
        kyt,
        0,
    )
    .await;
}

async fn lp(pool: &PgPool, address: &str, status: &str, linked: bool) -> (i64, Uuid) {
    let account = Uuid::new_v4();
    sqlx::query("INSERT INTO accounts (id) VALUES ($1)")
        .bind(account)
        .execute(pool)
        .await
        .unwrap();
    let id = sqlx::query_scalar(
        "INSERT INTO lps (legal_name, contact_email, owner_account_id, kyb_status, stellar_address, address_linked_at) \
         VALUES ('Acme', 'a@example.com', $1, $2, $3, CASE WHEN $4 THEN NOW() END) RETURNING id",
    )
    .bind(account)
    .bind(status)
    .bind(address)
    .bind(linked)
    .fetch_one(pool)
    .await
    .unwrap();
    (id, account)
}

async fn history(pool: &PgPool, (lp, account): (i64, Uuid), chain: i64, address: &str) {
    sqlx::query(
        "INSERT INTO lp_settlement_address_history (lp_id, chain_kind, chain_id, address, signer_address, linked_by_account_id) \
         VALUES ($1, 'stellar', $2, $3, $3, $4)",
    )
    .bind(lp)
    .bind(chain)
    .bind(address)
    .bind(account)
    .execute(pool)
    .await
    .unwrap();
}

async fn relinked_away(pool: &PgPool, chain: i64, address: &str) {
    let lp = lp(pool, &stellar(), "Passed", true).await;
    history(pool, lp, chain, address).await;
}

type ProfileState = (Option<i16>, Option<f32>, Option<Value>, bool, bool, bool);

async fn state(pool: &PgPool, chain: i64, wallet: &str) -> ProfileState {
    sqlx::query_as(
        "SELECT kyt_status, kyt_address_risk, kyt_address_signals, kyt_screened_at IS NOT NULL, \
         on_chain_allowed, updated_at > '2001-01-01' FROM lp_profiles WHERE chain_id = $1 AND wallet_address = $2",
    )
    .bind(chain)
    .bind(wallet)
    .fetch_one(pool)
    .await
    .unwrap()
}

type TransferState = (
    Option<i16>,
    Option<f32>,
    Option<Value>,
    Option<f32>,
    Option<Value>,
    Option<bool>,
);

async fn transfer(pool: &PgPool, id: i64, at: DateTime<Utc>) -> TransferState {
    sqlx::query_as(
        "SELECT kyt_status, kyt_tx_risk, kyt_tx_signals, kyt_sender_risk, kyt_sender_signals, \
         kyt_screened_at = $2 FROM contract_logs WHERE id = $1",
    )
    .bind(id)
    .bind(at)
    .fetch_one(pool)
    .await
    .unwrap()
}

#[tokio::test]
async fn stellar_allow_and_disallow_candidates_with_and_without_screening() {
    let Some(pool) = pool().await else { return };
    let repo = KycRepo::new(pool.clone());
    for screening in [false, true] {
        let c = chain();
        let p = &pool;

        let green = profile(p, c, stellar(), Some(1), true, false).await;
        deposit(p, c, &green, Some(1)).await;
        let red = profile(p, c, stellar(), Some(1), false, false).await;
        deposit(p, c, &red, Some(1)).await;
        let unscreened_deposit = profile(p, c, stellar(), Some(1), true, false).await;
        deposit(p, c, &unscreened_deposit, None).await;
        let failed = profile(p, c, stellar(), Some(2), true, false).await;
        deposit(p, c, &failed, Some(1)).await;
        let linked = profile(p, c, stellar(), Some(1), false, false).await;
        lp(p, &linked, "Passed", true).await;
        for (status, is_linked) in [("UnderReview", true), ("Passed", false)] {
            let w = profile(p, c, stellar(), Some(1), true, false).await;
            lp(p, &w, status, is_linked).await;
        }
        let lowercase = profile(p, c, stellar(), Some(1), true, false).await;
        deposit(p, c, &lowercase.to_lowercase(), Some(1)).await;
        let elsewhere = profile(p, c, stellar(), Some(1), true, false).await;
        deposit(p, c + 1, &elsewhere, Some(1)).await;
        let allowed = profile(p, c, stellar(), Some(1), true, true).await;
        deposit(p, c, &allowed, Some(1)).await;

        let relinked = profile(p, c, stellar(), Some(1), true, true).await;
        relinked_away(p, c, &relinked).await;
        let relinked_elsewhere = profile(p, c, stellar(), Some(1), true, true).await;
        relinked_away(p, c + 1, &relinked_elsewhere).await;
        let relinked_not_allowed = profile(p, c, stellar(), Some(1), true, false).await;
        relinked_away(p, c, &relinked_not_allowed).await;
        let held = profile(p, c, stellar(), Some(1), false, true).await;
        let holder = lp(p, &held, "Passed", true).await;
        history(p, holder, c, &held).await;
        let depositing = profile(p, c, stellar(), Some(1), true, true).await;
        deposit(p, c, &depositing, Some(1)).await;
        relinked_away(p, c, &depositing).await;
        let depositing_red = profile(p, c, stellar(), Some(1), false, true).await;
        deposit(p, c, &depositing_red, Some(1)).await;
        relinked_away(p, c, &depositing_red).await;
        let depositing_unscreened = profile(p, c, stellar(), Some(1), true, true).await;
        deposit(p, c, &depositing_unscreened, None).await;
        relinked_away(p, c, &depositing_unscreened).await;

        let mut allow = vec![&green, &linked];
        let mut disallow = vec![&relinked, &depositing_red];
        if screening {
            disallow.extend([&failed, &depositing_unscreened]);
        } else {
            allow.extend([&unscreened_deposit, &failed]);
        }

        let got_allow = sorted(wallets(
            repo.fetch_profiles_to_allow_stellar(c, screening)
                .await
                .unwrap(),
        ));
        let got_disallow = sorted(wallets(
            repo.fetch_profiles_to_disallow_stellar(c, screening)
                .await
                .unwrap(),
        ));
        let combo = format!("screening={screening}");
        assert_eq!(
            got_allow,
            sorted(allow).into_iter().cloned().collect::<Vec<_>>(),
            "allow {combo}"
        );
        assert_eq!(
            got_disallow,
            sorted(disallow).into_iter().cloned().collect::<Vec<_>>(),
            "disallow {combo}"
        );
        assert!(
            got_allow.iter().all(|w| !got_disallow.contains(w)),
            "{combo}"
        );
    }
}

// Rows backfilled before #1831 carry no chain_id; the NOT VALID check rejects new ones, so the test drops it
// inside a transaction it rolls back, and runs the query on that transaction.
#[tokio::test]
async fn stellar_disallow_takes_a_legacy_history_row_without_chain_id() {
    let Some(pool) = pool().await else { return };
    let (p, c) = (&pool, chain());
    let old = profile(p, c, stellar(), Some(1), true, true).await;
    let current = profile(p, c, stellar(), Some(1), true, true).await;
    let (lp_id, account) = lp(p, &current, "Passed", true).await;

    let mut tx = pool.begin().await.unwrap();
    sqlx::query(
        "ALTER TABLE lp_settlement_address_history DROP CONSTRAINT lp_settlement_address_history_chain_id_nn",
    )
    .execute(&mut *tx)
    .await
    .unwrap();
    for address in [&old, &current] {
        sqlx::query(
            "INSERT INTO lp_settlement_address_history (lp_id, chain_kind, chain_id, address, signer_address, linked_by_account_id) \
             VALUES ($1, 'stellar', NULL, $2, $2, $3)",
        )
        .bind(lp_id)
        .bind(address)
        .bind(account)
        .execute(&mut *tx)
        .await
        .unwrap();
    }
    for screening in [false, true] {
        let got: Vec<String> =
            sqlx::query_scalar(&disallow_candidates_sql(ChainKind::Stellar, screening))
                .bind(c)
                .fetch_all(&mut *tx)
                .await
                .unwrap();
        assert_eq!(got, vec![old.clone()], "screening={screening}");
    }
    tx.rollback().await.unwrap();
}

#[tokio::test]
async fn evm_allow_candidates_require_sumsub_green_and_clear_kyt_and_match_the_depositor_case_insensitively(
) {
    let Some(pool) = pool().await else { return };
    let repo = KycRepo::new(pool.clone());
    let (p, c) = (&pool, chain());

    let green = profile(p, c, evm(), Some(1), true, false).await;
    deposit(p, c, &format!("0x{}", green[2..].to_uppercase()), Some(1)).await;
    let red = profile(p, c, evm(), Some(1), false, false).await;
    deposit(p, c, &red, Some(1)).await;
    let unscreened_deposit = profile(p, c, evm(), Some(1), true, false).await;
    deposit(p, c, &unscreened_deposit, None).await;
    let unscreened_profile = profile(p, c, evm(), None, true, false).await;
    deposit(p, c, &unscreened_profile, Some(1)).await;
    let allowed = profile(p, c, evm(), Some(1), true, true).await;
    deposit(p, c, &allowed, Some(1)).await;
    let elsewhere = profile(p, c, evm(), Some(1), true, false).await;
    deposit(p, c + 1, &elsewhere, Some(1)).await;

    let got = wallets(repo.fetch_profiles_to_allow(c).await.unwrap());
    assert_eq!(got, vec![green]);
}

fn evm_address() -> String {
    format!("{}00000000", evm())
}

async fn link_evm(pool: &PgPool, (lp, account): (i64, Uuid), chain: i64, address: &str) {
    sqlx::query(
        "WITH linked AS (UPDATE lps SET evm_address = $2, evm_signer_address = $2, \
         evm_address_linked_at = NOW() WHERE id = $1) \
         INSERT INTO lp_settlement_address_history (lp_id, chain_kind, chain_id, address, signer_address, linked_by_account_id) \
         VALUES ($1, 'evm', $3, $2, $2, $4)",
    )
    .bind(lp)
    .bind(address)
    .bind(chain)
    .bind(account)
    .execute(pool)
    .await
    .unwrap();
}

async fn unlink_evm(pool: &PgPool, (lp, _): (i64, Uuid)) {
    sqlx::query(
        "UPDATE lps SET evm_address = NULL, evm_signer_address = NULL, \
         evm_address_linked_at = NULL WHERE id = $1",
    )
    .bind(lp)
    .execute(pool)
    .await
    .unwrap();
}

async fn set_kyb(pool: &PgPool, (lp, _): (i64, Uuid), status: &str) {
    sqlx::query("UPDATE lps SET kyb_status = $2 WHERE id = $1")
        .bind(lp)
        .bind(status)
        .execute(pool)
        .await
        .unwrap();
}

#[tokio::test]
async fn evm_linked_wallet_of_a_passed_lp_is_allowed_until_relink_or_kyb_change() {
    let Some(pool) = pool().await else { return };
    let repo = KycRepo::new(pool.clone());
    let (p, c) = (&pool, chain());
    let holder = lp(p, &stellar(), "Passed", false).await;
    let wallet = evm_address();
    link_evm(p, holder, c, &wallet).await;
    let review = lp(p, &stellar(), "UnderReview", false).await;
    let unreviewed = evm_address();
    link_evm(p, review, c, &unreviewed).await;

    for chain_id in [c, c, c + 1] {
        repo.populate_profiles_from_linked_settlement_addresses_evm(chain_id)
            .await
            .unwrap();
    }
    assert!(repo.get_lp_profile(c, &unreviewed).await.unwrap().is_none());
    let allow = |chain_id| {
        let repo = &repo;
        async move { wallets(repo.fetch_profiles_to_allow(chain_id).await.unwrap()) }
    };
    let disallow = |chain_id| {
        let repo = &repo;
        async move { wallets(repo.fetch_profiles_to_disallow(chain_id).await.unwrap()) }
    };
    assert!(!allow(c).await.contains(&wallet), "unscreened");

    for chain_id in [c, c + 1] {
        repo.set_kyt_address_screening(chain_id, &wallet, 0.1, &json!({}), Utc::now(), false)
            .await
            .unwrap();
        assert!(allow(chain_id).await.contains(&wallet));
        repo.set_on_chain_allowed(chain_id, &wallet).await.unwrap();
        assert!(!disallow(chain_id).await.contains(&wallet));
    }

    set_kyb(p, holder, "UnderReview").await;
    assert!(disallow(c).await.contains(&wallet));
    set_kyb(p, holder, "Passed").await;
    assert!(!disallow(c).await.contains(&wallet));

    unlink_evm(p, holder).await;
    for chain_id in [c, c + 1] {
        assert!(disallow(chain_id).await.contains(&wallet));
    }
    link_evm(p, holder, c, &wallet).await;
    assert!(!disallow(c).await.contains(&wallet));

    link_evm(p, holder, c, &evm_address()).await;
    for chain_id in [c, c + 1] {
        assert!(disallow(chain_id).await.contains(&wallet));
        repo.set_disallowed(chain_id, &wallet).await.unwrap();
        assert!(!allow(chain_id).await.contains(&wallet));
    }
}

#[tokio::test]
async fn evm_relinked_wallet_keeps_access_while_the_sumsub_path_still_admits_it() {
    let Some(pool) = pool().await else { return };
    let repo = KycRepo::new(pool.clone());
    let (p, c) = (&pool, chain());
    let holder = lp(p, &stellar(), "Passed", false).await;
    let green = profile(p, c, evm_address(), Some(1), true, true).await;
    deposit(p, c, &format!("0x{}", green[2..].to_uppercase()), Some(1)).await;
    let red = profile(p, c, evm_address(), Some(1), false, true).await;
    deposit(p, c, &red, Some(1)).await;
    let current = evm_address();
    for wallet in [&green, &red, &current] {
        link_evm(p, holder, c, wallet).await;
    }

    let got = wallets(repo.fetch_profiles_to_disallow(c).await.unwrap());
    assert_eq!(got, vec![red]);
}

#[tokio::test]
async fn kyt_failed_profiles_are_disallow_candidates_and_set_disallowed_skips_revoked_rows() {
    let Some(pool) = pool().await else { return };
    let repo = KycRepo::new(pool.clone());
    let (p, c) = (&pool, chain());
    let failed_allowed = profile(p, c, evm(), Some(2), true, true).await;
    let failed_revoked = profile(p, c, evm(), Some(2), true, false).await;
    profile(p, c, evm(), Some(1), true, true).await;
    profile(p, c, evm(), None, true, true).await;
    profile(p, c + 1, evm(), Some(2), true, true).await;

    let got = wallets(repo.fetch_profiles_to_disallow(c).await.unwrap());
    assert_eq!(
        sorted(got),
        sorted(vec![failed_allowed.clone(), failed_revoked.clone()])
    );

    sqlx::query("UPDATE lp_profiles SET updated_at = '2000-01-01' WHERE chain_id = $1")
        .bind(c)
        .execute(p)
        .await
        .unwrap();
    repo.set_disallowed(c, &failed_allowed).await.unwrap();
    repo.set_disallowed(c, &failed_revoked).await.unwrap();
    let (_, _, _, _, allowed, touched) = state(p, c, &failed_allowed).await;
    assert_eq!((allowed, touched), (false, true));
    let (_, _, _, _, allowed, touched) = state(p, c, &failed_revoked).await;
    assert_eq!((allowed, touched), (false, false));
}

#[tokio::test]
async fn unverified_transfers_and_unscreened_profiles_are_per_chain_ordered_and_limited() {
    let Some(pool) = pool().await else { return };
    let repo = KycRepo::new(pool.clone());
    let (p, c) = (&pool, chain());
    let (user, withdrawer) = (evm(), evm());
    let dep = log(
        p,
        c,
        "DepositRequested",
        json!({"user": user, "receiver": "r", "amount": "5"}),
        None,
        0,
    )
    .await;
    let wd = log(
        p,
        c,
        "WithdrawalRequested",
        json!({"withdrawer": withdrawer, "amount": "7"}),
        None,
        0,
    )
    .await;
    log(
        p,
        c,
        "DepositRequested",
        json!({ "user": user }),
        Some(1),
        0,
    )
    .await;
    log(p, c, "Transfer", json!({ "user": user }), None, 0).await;
    log(
        p,
        c + 1,
        "DepositRequested",
        json!({ "user": user }),
        None,
        0,
    )
    .await;

    let got: Vec<_> = repo
        .fetch_unverified_transfers_for_chain(c, 10)
        .await
        .unwrap()
        .into_iter()
        .map(|t| {
            (
                t.id,
                t.event_name,
                t.sender,
                t.receiver,
                t.amount.map(|a| a.to_string()),
                t.chain_id,
            )
        })
        .collect();
    assert_eq!(
        got,
        vec![
            (
                dep,
                "DepositRequested".into(),
                Some(user),
                Some("r".into()),
                Some("5".into()),
                c
            ),
            (
                wd,
                "WithdrawalRequested".into(),
                Some(withdrawer),
                None,
                Some("7".into()),
                c
            ),
        ]
    );
    let first = repo
        .fetch_unverified_transfers_for_chain(c, 1)
        .await
        .unwrap();
    assert_eq!(first.iter().map(|t| t.id).collect::<Vec<_>>(), vec![dep]);

    let newer = profile(p, c, evm(), None, false, false).await;
    age(p, c, &newer, 2000, false).await;
    let older = profile(p, c, evm(), None, false, false).await;
    age(p, c, &older, 1000, false).await;
    let screened = profile(p, c, evm(), None, false, false).await;
    age(p, c, &screened, 10, true).await;
    profile(p, c + 1, evm(), None, false, false).await;
    let stale_clear = profile(p, c, evm(), Some(1), false, false).await;
    let stale_failed = profile(p, c, evm(), Some(2), false, false).await;
    sqlx::query(
        "UPDATE lp_profiles SET kyt_screened_at = NOW() - INTERVAL '40 days' \
         WHERE chain_id = $1 AND wallet_address = ANY($2)",
    )
    .bind(c)
    .bind(vec![stale_clear.clone(), stale_failed])
    .execute(p)
    .await
    .unwrap();
    let month = 30 * 24 * 3600;
    let got = wallets(repo.fetch_unscreened_profiles(c, 10, month).await.unwrap());
    assert_eq!(got, vec![older.clone(), newer.clone(), stale_clear]);
    let unscreened = vec![older.clone(), newer];
    assert_eq!(
        wallets(
            repo.fetch_unscreened_profiles(c, 10, 50 * 24 * 3600)
                .await
                .unwrap()
        ),
        unscreened
    );
    assert_eq!(
        wallets(repo.fetch_unscreened_profiles(c, 1, month).await.unwrap()),
        vec![older]
    );
}

#[tokio::test]
async fn kyt_backlog_counts_unscreened_rows_and_their_oldest_timestamps() {
    let Some(pool) = pool().await else { return };
    let repo = KycRepo::new(pool.clone());
    let (p, c) = (&pool, chain());
    let b = repo.kyt_backlog(c, 30 * 24 * 3600).await.unwrap();
    assert_eq!(
        (
            b.transfers,
            b.oldest_transfer_ts,
            b.profiles,
            b.oldest_profile_ts
        ),
        (0, None, 0, None)
    );

    log(p, c, "DepositRequested", json!({}), None, 100).await;
    log(p, c, "WithdrawalRequested", json!({}), None, 50).await;
    log(p, c, "DepositRequested", json!({}), Some(1), 10).await;
    log(p, c, "Transfer", json!({}), None, 5).await;
    log(p, c + 1, "DepositRequested", json!({}), None, 1).await;
    for (created, screened) in [(2000, false), (1000, false), (10, true)] {
        let w = profile(p, c, evm(), None, false, false).await;
        age(p, c, &w, created, screened).await;
    }
    let other = profile(p, c + 1, evm(), None, false, false).await;
    age(p, c + 1, &other, 5, false).await;

    let month = 30 * 24 * 3600;
    let stale_clear = profile(p, c, evm(), Some(1), false, false).await;
    let stale_failed = profile(p, c, evm(), Some(2), false, false).await;
    sqlx::query(
        "UPDATE lp_profiles SET kyt_screened_at = NOW() - INTERVAL '40 days' \
         WHERE chain_id = $1 AND wallet_address = ANY($2)",
    )
    .bind(c)
    .bind(vec![stale_clear, stale_failed])
    .execute(p)
    .await
    .unwrap();

    let b = repo.kyt_backlog(c, month).await.unwrap();
    assert_eq!(
        (
            b.transfers,
            b.oldest_transfer_ts,
            b.profiles,
            b.oldest_profile_ts
        ),
        (2, Some(50), 3, Some(1000))
    );
    let b = repo.kyt_backlog(c, 50 * 24 * 3600).await.unwrap();
    assert_eq!((b.profiles, b.oldest_profile_ts), (2, Some(1000)));
}

#[tokio::test]
async fn transfer_kyt_result_lands_on_its_own_row_and_side() {
    let Some(pool) = pool().await else { return };
    let repo = KycRepo::new(pool.clone());
    let (p, c) = (&pool, chain());
    let wd = log(p, c, "WithdrawalRequested", json!({}), None, 0).await;
    let dep = log(p, c, "DepositRequested", json!({}), None, 0).await;
    let sig = json!({ "sanctions": 1.0 });

    let risky = KytTransferResult::screened(false, true, 0.9, sig.clone());
    repo.set_transfer_kyt_result(wd, &risky).await.unwrap();
    assert_eq!(
        transfer(p, wd, risky.screened_at).await,
        (
            Some(2),
            None,
            None,
            Some(0.9),
            Some(sig.clone()),
            Some(true)
        )
    );
    assert_eq!(
        transfer(p, dep, risky.screened_at).await,
        (None, None, None, None, None, None)
    );

    let clear = KytTransferResult::screened(true, false, 0.2, sig.clone());
    repo.set_transfer_kyt_result(dep, &clear).await.unwrap();
    assert_eq!(
        transfer(p, dep, clear.screened_at).await,
        (Some(1), Some(0.2), Some(sig), None, None, Some(true))
    );
}

#[tokio::test]
async fn repeated_unavailable_screenings_collapse_and_outcome_changes_are_kept() {
    let Some(pool) = pool().await else { return };
    let repo = KycRepo::new(pool.clone());
    let (p, c) = (&pool, chain());
    let (a, b) = (evm(), evm());
    let down = || Verdict::Unavailable(anyhow::anyhow!("provider down"));
    let steps = [
        ("aml", "fake", c, &a, down()),
        ("aml", "fake", c, &a, down()),
        ("aml", "other", c, &a, down()),
        ("kyt", "fake", c, &a, down()),
        ("aml", "fake", c, &b, down()),
        ("aml", "fake", c + 1, &a, down()),
        ("aml", "fake", c, &a, Verdict::new(0.3, json!({}), false)),
        ("aml", "fake", c, &a, down()),
        ("aml", "fake", c, &a, down()),
        ("aml", "fake", c, &a, Verdict::new(0.9, json!({}), true)),
    ];
    for (check_kind, provider, chain_id, subject, verdict) in &steps {
        let record = ScreeningRecord {
            check_kind,
            provider,
            chain_id: *chain_id,
            subject,
            error_class: Some("timeout"),
        };
        repo.record_screening(&record, verdict).await.unwrap();
    }

    let rows: Vec<String> = sqlx::query_scalar(
        "SELECT concat_ws(' ', check_kind, provider, chain_id - $1, \
         CASE subject WHEN $2 THEN 'a' WHEN $3 THEN 'b' END, outcome) \
         FROM screenings WHERE chain_id IN ($1, $1 + 1) ORDER BY id",
    )
    .bind(c)
    .bind(&a)
    .bind(&b)
    .fetch_all(p)
    .await
    .unwrap();
    assert_eq!(
        rows,
        [
            "aml fake 0 a unavailable",
            "aml other 0 a unavailable",
            "kyt fake 0 a unavailable",
            "aml fake 0 b unavailable",
            "aml fake 1 a unavailable",
            "aml fake 0 a clear",
            "aml fake 0 a unavailable",
            "aml fake 0 a flagged",
        ]
    );
}

#[tokio::test]
async fn address_screening_and_event_failure_never_downgrade_a_failed_profile() {
    let Some(pool) = pool().await else { return };
    let repo = KycRepo::new(pool.clone());
    let (p, c) = (&pool, chain());
    let clear = profile(p, c, evm(), None, false, false).await;
    let risky = profile(p, c, evm(), None, false, false).await;
    profile(p, c + 1, clear.clone(), None, false, false).await;
    let (low, high) = (json!({ "a": 0.1 }), json!({ "a": 0.8 }));
    let unscreened = (None, None, None, false, false, true);

    repo.set_kyt_address_screening(c, &clear, 0.1, &low, Utc::now(), false)
        .await
        .unwrap();
    repo.set_kyt_address_screening(c, &risky, 0.8, &high, Utc::now(), true)
        .await
        .unwrap();
    assert_eq!(
        state(p, c, &clear).await,
        (Some(1), Some(0.1), Some(low.clone()), true, false, true)
    );
    assert_eq!(
        state(p, c, &risky).await,
        (Some(2), Some(0.8), Some(high.clone()), true, false, true)
    );
    assert_eq!(state(p, c + 1, &clear).await, unscreened);

    repo.set_profile_kyt_failed(c, &clear).await.unwrap();
    assert_eq!(state(p, c, &clear).await.0, Some(2));
    repo.set_kyt_address_screening(c, &clear, 0.2, &low, Utc::now(), false)
        .await
        .unwrap();
    assert_eq!(
        state(p, c, &clear).await,
        (Some(2), Some(0.2), Some(low), true, false, true)
    );
    repo.set_kyt_address_screening(c, &risky, 0.1, &high, Utc::now(), false)
        .await
        .unwrap();
    assert_eq!(state(p, c, &risky).await.0, Some(2));
    assert_eq!(state(p, c + 1, &clear).await, unscreened);
}

#[tokio::test]
async fn populate_seeds_profiles_only_for_passed_lps_with_a_linked_address() {
    let Some(pool) = pool().await else { return };
    let repo = KycRepo::new(pool.clone());
    let (p, c) = (&pool, chain());
    let passed = stellar();
    lp(p, &passed, "Passed", true).await;
    let unlinked = stellar();
    lp(p, &unlinked, "Passed", false).await;
    let review = stellar();
    lp(p, &review, "UnderReview", true).await;

    for _ in 0..2 {
        repo.populate_profiles_from_linked_settlement_addresses_stellar(c)
            .await
            .unwrap();
    }
    assert!(repo.get_lp_profile(c, &passed).await.unwrap().is_some());
    assert!(repo.get_lp_profile(c, &unlinked).await.unwrap().is_none());
    assert!(repo.get_lp_profile(c, &review).await.unwrap().is_none());
}
