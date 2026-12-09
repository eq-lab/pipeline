// spec: docs/product-specs/trustee-actions.md; docs/RELIABILITY.md § DB-backed integration tests
use std::collections::HashMap;
use std::sync::{Arc, Mutex};

use chrono::{Duration, Utc};
use pipeline_worker::trustee_actions::{
    fordefi_idempotence_id, ActionBuilder, BuildError, Built, TrusteeActionTracker,
};
use serde_json::json;
use shared::custody::{CustodyError, CustodyRawTransaction, RawStellarTx, RawTxStatus};
use shared::trustee_actions::{NewAction, TrusteeAction, TrusteeActionRepo};
use sqlx::PgPool;
use uuid::Uuid;

struct FakeBuilder;

#[async_trait::async_trait]
impl ActionBuilder for FakeBuilder {
    async fn build(&self, a: &TrusteeAction) -> Result<Built, BuildError> {
        match a.params["loan_id"].as_u64() {
            Some(3) => Err(BuildError::Refused(
                "simulation failed: WrongCurrentStatus".into(),
            )),
            Some(4) => Ok(Built {
                xdr: "xdr".into(),
                valid_until: Utc::now() - Duration::seconds(1),
            }),
            _ => Ok(Built {
                xdr: "xdr".into(),
                valid_until: Utc::now() + Duration::hours(1),
            }),
        }
    }
}

#[derive(Default)]
struct FakeFordefi {
    sent: Mutex<Vec<RawStellarTx>>,
    states: Mutex<HashMap<String, RawTxStatus>>,
}

#[async_trait::async_trait]
impl CustodyRawTransaction for FakeFordefi {
    async fn send_stellar_raw(&self, tx: &RawStellarTx) -> Result<String, CustodyError> {
        self.sent.lock().unwrap().push(tx.clone());
        Ok(format!("fd-{}", tx.idempotence_id))
    }

    async fn get_raw(&self, id: &str) -> Result<RawTxStatus, CustodyError> {
        Ok(self
            .states
            .lock()
            .unwrap()
            .get(id)
            .cloned()
            .unwrap_or(RawTxStatus::WaitingApproval))
    }
}

async fn status(repo: &TrusteeActionRepo, id: Uuid) -> (String, Option<String>, Option<String>) {
    let a = repo.get(id).await.unwrap().unwrap();
    (a.status, a.error, a.tx_hash)
}

#[tokio::test]
async fn actions_move_from_submit_to_a_final_state_with_reasons() {
    let Ok(url) = std::env::var("PIPELINE_PG_TEST_URL") else {
        return;
    };
    let pool = PgPool::connect(&url).await.unwrap();
    shared::migrations::run(&pool, Some(1)).await.unwrap();
    let chain = rand::random::<u32>() as i64 + 1_000_000;
    let person = Uuid::new_v4();
    let email = format!("trustee-{person}@example.com");
    sqlx::query("INSERT INTO accounts (id, email, email_verified_at) VALUES ($1, $2, now())")
        .bind(person)
        .bind(&email)
        .execute(&pool)
        .await
        .unwrap();
    let repo = TrusteeActionRepo::new(pool.clone());
    let mut ids = HashMap::new();
    for loan in [1u32, 2, 3, 4] {
        let params = json!({ "loan_id": loan, "status": "WatchList", "metadata_uri": "ipfs://x" });
        let vault = Uuid::new_v4().to_string();
        let a = repo
            .submit(&NewAction {
                chain_id: chain,
                action_type: "update_mutable",
                params: &params,
                role: "trustee",
                vault_id: &vault,
                vault_address: "G",
                created_by: person,
                idempotency_key: &format!("k{loan}"),
            })
            .await
            .unwrap();
        ids.insert(loan, a);
    }
    let fordefi = Arc::new(FakeFordefi::default());
    let tracker = || TrusteeActionTracker {
        chain_id: chain,
        network: "stellar_testnet".into(),
        builder: Arc::new(FakeBuilder),
        custody: fordefi.clone(),
        repo: TrusteeActionRepo::new(pool.clone()),
    };
    let (a, b) = (tracker(), tracker());
    tokio::join!(a.run(), b.run());

    let sent = fordefi.sent.lock().unwrap().clone();
    assert_eq!(
        sent.len(),
        3,
        "one Fordefi create per buildable action, across two workers"
    );
    let first = sent
        .iter()
        .find(|t| t.idempotence_id == fordefi_idempotence_id(&ids[&1]))
        .unwrap();
    assert!(
        first.note.contains(&email) && first.note.contains("update_mutable loan 1 to WatchList"),
        "{}",
        first.note
    );
    assert_eq!(status(&repo, ids[&1].id).await.0, "waiting_approval");
    assert_eq!(
        status(&repo, ids[&3].id).await,
        (
            "failed".into(),
            Some("simulation failed: WrongCurrentStatus".into()),
            None
        )
    );
    let fd = |loan: u32| format!("fd-{}", fordefi_idempotence_id(&ids[&loan]));
    let fordefi_says = |loan: u32, s: RawTxStatus| {
        fordefi.states.lock().unwrap().insert(fd(loan), s);
    };

    fordefi_says(1, RawTxStatus::Signed);
    fordefi_says(
        2,
        RawTxStatus::Rejected {
            reason: "rejected by an approver".into(),
        },
    );
    tracker().run().await;
    assert_eq!(status(&repo, ids[&1].id).await.0, "signed");
    assert_eq!(
        status(&repo, ids[&2].id).await,
        (
            "rejected".into(),
            Some("rejected by an approver".into()),
            None
        )
    );
    assert_eq!(status(&repo, ids[&4].id).await.0, "expired");

    fordefi_says(1, RawTxStatus::Submitted);
    tracker().run().await;
    fordefi_says(
        1,
        RawTxStatus::Done {
            tx_hash: "abc".into(),
        },
    );
    tracker().run().await;
    assert_eq!(
        status(&repo, ids[&1].id).await,
        ("done".into(), None, Some("abc".into()))
    );
    let moves: Vec<_> = repo
        .history(ids[&1].id)
        .await
        .unwrap()
        .into_iter()
        .map(|(from, to, _)| format!("{}>{to}", from.unwrap_or_default()))
        .collect();
    assert_eq!(
        moves,
        [
            ">queued",
            "queued>creating",
            "creating>waiting_approval",
            "waiting_approval>signed",
            "signed>submitted",
            "submitted>done"
        ]
    );
    assert_eq!(
        fordefi.sent.lock().unwrap().len(),
        3,
        "nothing re-sent on later ticks"
    );

    sqlx::query("UPDATE trustee_actions SET status = 'queued' WHERE id = $1")
        .bind(ids[&3].id)
        .execute(&pool)
        .await
        .unwrap();
    sqlx::query("UPDATE trustee_actions SET status = 'creating', updated_at = now() - interval '1 hour' WHERE id = $1")
        .bind(ids[&2].id)
        .execute(&pool)
        .await
        .unwrap();
    tracker().run().await;
    let (s, e, _) = status(&repo, ids[&2].id).await;
    assert_eq!(s, "failed");
    assert!(e.unwrap().contains("outcome unknown"));
    assert_eq!(
        fordefi.sent.lock().unwrap().len(),
        3,
        "a create cut off by a restart is not re-sent"
    );
}

/// Fordefi answers each create with the next scripted outcome; `None` means success.
#[derive(Default)]
struct FlakyFordefi {
    script: Mutex<Vec<Option<&'static str>>>,
    sent: Mutex<Vec<Uuid>>,
}

#[async_trait::async_trait]
impl CustodyRawTransaction for FlakyFordefi {
    async fn send_stellar_raw(&self, tx: &RawStellarTx) -> Result<String, CustodyError> {
        self.sent.lock().unwrap().push(tx.idempotence_id);
        let next = self.script.lock().unwrap().remove(0);
        match next {
            None => Ok(format!("fd-{}", tx.idempotence_id)),
            Some("unavailable") => Err(CustodyError::Unavailable(anyhow::anyhow!(
                "connection refused"
            ))),
            Some(_) => Err(CustodyError::Ambiguous {
                idempotence_id: tx.idempotence_id,
                error: anyhow::anyhow!("timed out"),
            }),
        }
    }

    async fn get_raw(&self, _id: &str) -> Result<RawTxStatus, CustodyError> {
        Ok(RawTxStatus::WaitingApproval)
    }
}

#[tokio::test]
async fn an_unreachable_fordefi_retries_the_same_create_and_an_unknown_outcome_is_not_re_sent() {
    let Ok(url) = std::env::var("PIPELINE_PG_TEST_URL") else {
        return;
    };
    let pool = PgPool::connect(&url).await.unwrap();
    shared::migrations::run(&pool, Some(1)).await.unwrap();
    let chain = rand::random::<u32>() as i64 + 1_000_000;
    let person = Uuid::new_v4();
    sqlx::query("INSERT INTO accounts (id, email, email_verified_at) VALUES ($1, $2, now())")
        .bind(person)
        .bind(format!("trustee-{person}@example.com"))
        .execute(&pool)
        .await
        .unwrap();
    let repo = TrusteeActionRepo::new(pool.clone());
    let submit = |key: &'static str, vault: String| {
        let repo = repo.clone();
        async move {
            let params = json!({ "loan_id": 1, "status": "WatchList", "metadata_uri": "ipfs://x" });
            repo.submit(&NewAction {
                chain_id: chain,
                action_type: "update_mutable",
                params: &params,
                role: "trustee",
                vault_id: &vault,
                vault_address: "G",
                created_by: person,
                idempotency_key: key,
            })
            .await
            .unwrap()
        }
    };
    let vault = Uuid::new_v4().to_string();
    let retried = submit("retry", vault.clone()).await;
    let fordefi = Arc::new(FlakyFordefi {
        script: Mutex::new(vec![Some("unavailable"), None, Some("ambiguous")]),
        ..FlakyFordefi::default()
    });
    let tracker = TrusteeActionTracker {
        chain_id: chain,
        network: "stellar_testnet".into(),
        builder: Arc::new(FakeBuilder),
        custody: fordefi.clone(),
        repo: repo.clone(),
    };

    tracker.run().await;
    assert_eq!(status(&repo, retried.id).await.0, "queued");
    tracker.run().await;
    assert_eq!(status(&repo, retried.id).await.0, "waiting_approval");
    assert_eq!(
        *fordefi.sent.lock().unwrap(),
        vec![fordefi_idempotence_id(&retried); 2],
        "the retry reuses the action's idempotence id"
    );

    sqlx::query("UPDATE trustee_actions SET status = 'done' WHERE id = $1")
        .bind(retried.id)
        .execute(&pool)
        .await
        .unwrap();
    let unknown = submit("unknown", vault).await;
    tracker.run().await;
    let (s, e, _) = status(&repo, unknown.id).await;
    assert_eq!(s, "failed");
    assert!(e.unwrap().contains("unknown outcome"));
    tracker.run().await;
    assert_eq!(
        fordefi.sent.lock().unwrap().len(),
        3,
        "an unknown create outcome is not re-sent"
    );
}
