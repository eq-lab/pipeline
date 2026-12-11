// Fordefi custody adapter against synthetic-* fixtures shaped from Fordefi's published API examples; no live calls.
// spec: docs/references/backend.md#custody-transfers-fordefi
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Arc;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use async_trait::async_trait;
use base64::{engine::general_purpose::STANDARD, Engine};
use mockito::Matcher;
use ring::rand::SystemRandom;
use ring::signature::{
    EcdsaKeyPair, KeyPair, UnparsedPublicKey, ECDSA_P256_SHA256_ASN1,
    ECDSA_P256_SHA256_ASN1_SIGNING,
};
use serde_json::{json, Value};
use shared::chains::ChainKind;
use shared::custody::{
    idempotence_id, CustodyError, CustodyRawTransaction, CustodyTransfer, RawStellarTx,
    RawTxStatus, StellarSequence, Transfer, TransferStatus,
};
use shared::fordefi::{FordefiClient, FordefiSettings, STELLAR_FEE_STROOPS};
use stellar_xdr::curr::{
    AccountId, Asset, Limits, MuxedAccount, OperationBody, Preconditions,
    PublicKey as XdrPublicKey, ReadXdr, TransactionEnvelope, Uint256,
};
use uuid::Uuid;

const TOKEN: &str = "api-user-token";
const VAULT: &str = "3f1e5b52-2b5c-4d8e-9a71-0c6f2a9d4e11";
const VAULT_EVM: &str = "0x00000000000000000000000000000000000000bb";
const USDC_EVM: &str = "0x1c7d4b196cb0c7b01d743fbc6116a902379c7238";
const TO_EVM: &str = "0x00000000000000000000000000000000000000aa";
const EVM_TX: &str = "0b6f0f43-6a8e-4c6f-9a55-3b1f6a1c2d10";
const STELLAR_TX: &str = "7d1c2e9a-1f0b-4b8e-8d3c-5a6b7c8d9e01";
const VAULT_SEQ: i64 = 4_242_000_017;

fn fixture(name: &str) -> String {
    std::fs::read_to_string(format!(
        "{}/tests/fixtures/fordefi/{name}",
        env!("CARGO_MANIFEST_DIR")
    ))
    .unwrap()
}

fn account(byte: u8) -> String {
    stellar_strkey::ed25519::PublicKey([byte; 32])
        .to_string()
        .as_str()
        .to_owned()
}

struct FakeSequence;

#[async_trait]
impl StellarSequence for FakeSequence {
    async fn account_sequence(&self, account: &[u8; 32]) -> anyhow::Result<Option<i64>> {
        assert_eq!(account, &[5u8; 32], "sequence of the vault account");
        Ok(Some(VAULT_SEQ))
    }
}

fn pem_key() -> (String, Vec<u8>) {
    let rng = SystemRandom::new();
    let der = EcdsaKeyPair::generate_pkcs8(&ECDSA_P256_SHA256_ASN1_SIGNING, &rng).unwrap();
    let pair =
        EcdsaKeyPair::from_pkcs8(&ECDSA_P256_SHA256_ASN1_SIGNING, der.as_ref(), &rng).unwrap();
    let pem = format!(
        "-----BEGIN PRIVATE KEY-----\\n{}\\n-----END PRIVATE KEY-----",
        STANDARD.encode(der.as_ref())
    );
    (pem, pair.public_key().as_ref().to_vec())
}

fn settings(url: &str, pem: &str) -> FordefiSettings {
    let vars = [
        ("FORDEFI_API_USER_TOKEN", TOKEN.to_owned()),
        ("FORDEFI_API_SIGNING_KEY", pem.to_owned()),
        ("FORDEFI_BASE_URL", url.to_owned()),
        ("CHAIN_1_FORDEFI_VAULT_ID", VAULT.to_owned()),
        ("CHAIN_1_FORDEFI_VAULT_ADDRESS", VAULT_EVM.to_owned()),
        ("CHAIN_1_FORDEFI_CHAIN", "evm_ethereum_hoodi".to_owned()),
        ("CHAIN_2_FORDEFI_VAULT_ID", VAULT.to_owned()),
        ("CHAIN_2_FORDEFI_VAULT_ADDRESS", account(5)),
        ("CHAIN_2_FORDEFI_CHAIN", "stellar_testnet".to_owned()),
    ];
    let chains = [(1, ChainKind::Evm), (2, ChainKind::Stellar)];
    let s = FordefiSettings::parse(&chains, |k| {
        vars.iter().find(|(n, _)| *n == k).map(|(_, v)| v.clone())
    })
    .unwrap();
    FordefiSettings {
        backoff: Duration::from_millis(10),
        ..s
    }
}

fn client(url: &str, pem: &str) -> FordefiClient {
    FordefiClient::new(settings(url, pem), Some(Arc::new(FakeSequence)))
}

fn transfer(chain_id: i64, to: &str, asset: &str, key: &str) -> Transfer {
    Transfer {
        chain_id,
        from_vault: VAULT.to_owned(),
        to_address: to.to_owned(),
        asset: asset.to_owned(),
        amount: "2500000".to_owned(),
        idempotency_key: key.to_owned(),
    }
}

fn signature_is_valid(public: Arc<Vec<u8>>) -> impl Fn(&mockito::Request) -> bool {
    move |req| {
        let header = |n: &str| req.header(n)[0].to_str().unwrap().to_owned();
        let body = String::from_utf8(req.body().unwrap().clone()).unwrap();
        let payload = format!("/api/v1/transactions|{}|{body}", header("x-timestamp"));
        let sig = STANDARD.decode(header("x-signature")).unwrap();
        UnparsedPublicKey::new(&ECDSA_P256_SHA256_ASN1, public.as_slice())
            .verify(payload.as_bytes(), &sig)
            .is_ok()
    }
}

#[test]
fn idempotence_id_is_deterministic_per_key() {
    let a = idempotence_id("deposit:560048:42");
    assert_eq!(a, idempotence_id("deposit:560048:42"));
    assert_ne!(a, idempotence_id("deposit:560048:43"));
}

#[tokio::test]
async fn evm_erc20_send_is_signed_idempotent_and_polls_to_completed() {
    let mut server = mockito::Server::new_async().await;
    let (pem, public) = pem_key();
    let key = "deposit:1:42";
    let create = server
        .mock("POST", "/api/v1/transactions")
        .match_header("authorization", format!("Bearer {TOKEN}").as_str())
        .match_header("x-idempotence-id", idempotence_id(key).to_string().as_str())
        .match_body(Matcher::Json(json!({
            "vault_id": VAULT,
            "signer_type": "api_signer",
            "type": "evm_transaction",
            "note": key,
            "details": {
                "type": "evm_transfer",
                "gas": { "type": "priority", "priority_level": "medium" },
                "to": TO_EVM,
                "asset_identifier": {
                    "type": "evm",
                    "details": {
                        "type": "erc20",
                        "token": { "chain": "evm_ethereum_hoodi", "hex_repr": USDC_EVM },
                    },
                },
                "value": { "type": "value", "value": "2500000" },
            },
        })))
        .match_request(signature_is_valid(Arc::new(public)))
        .with_body(fixture("synthetic-evm-created.json"))
        .expect(1)
        .create_async()
        .await;
    let get = server
        .mock("GET", format!("/api/v1/transactions/{EVM_TX}").as_str())
        .match_header("authorization", format!("Bearer {TOKEN}").as_str())
        .with_body(fixture("synthetic-evm-completed.json"))
        .create_async()
        .await;
    let c = client(&server.url(), &pem);
    let id = c
        .send_transfer(&transfer(1, TO_EVM, USDC_EVM, key))
        .await
        .unwrap();
    assert_eq!(id, EVM_TX);
    assert_eq!(
        c.get_transfer(&id).await.unwrap(),
        TransferStatus::Completed {
            tx_hash: "0x5c504ed432cb51138bcf09aa5e8a410dd4a1e204ef84bfed1be16dfba1b22060".into()
        }
    );
    create.assert_async().await;
    get.assert_async().await;
}

#[tokio::test]
async fn stellar_sends_a_raw_usdc_payment_xdr_from_the_vault() {
    let mut server = mockito::Server::new_async().await;
    let (pem, public) = pem_key();
    let (to, issuer) = (account(7), account(9));
    let body = Arc::new(std::sync::Mutex::new(None::<Value>));
    let seen = Arc::clone(&body);
    let signed = signature_is_valid(Arc::new(public));
    let create = server
        .mock("POST", "/api/v1/transactions")
        .match_request(move |req| {
            *seen.lock().unwrap() = serde_json::from_slice(req.body().unwrap()).ok();
            signed(req)
        })
        .with_body(fixture("synthetic-aborted.json"))
        .expect(1)
        .create_async()
        .await;
    let c = client(&server.url(), &pem);
    let id = c
        .send_transfer(&transfer(2, &to, &format!("USDC:{issuer}"), "deposit:2:7"))
        .await
        .unwrap();
    assert_eq!(id, STELLAR_TX);
    create.assert_async().await;

    let body = body.lock().unwrap().clone().unwrap();
    assert_eq!(body["vault_id"], VAULT);
    assert_eq!(body["signer_type"], "api_signer");
    assert_eq!(body["type"], "stellar_transaction");
    assert_eq!(body["note"], "deposit:2:7");
    let d = &body["details"];
    assert_eq!(d["type"], "stellar_raw_transaction");
    assert_eq!(d["chain"], "stellar_testnet");
    assert_eq!(d["push_mode"], "auto");
    let env = TransactionEnvelope::from_xdr_base64(d["xdr_data"].as_str().unwrap(), Limits::none())
        .unwrap();
    let TransactionEnvelope::Tx(env) = env else {
        panic!("v1 envelope")
    };
    assert!(env.signatures.is_empty(), "unsigned");
    let tx = env.tx;
    assert_eq!(tx.source_account, MuxedAccount::Ed25519(Uint256([5u8; 32])));
    assert_eq!(tx.seq_num.0, VAULT_SEQ + 1);
    assert_eq!(tx.fee, STELLAR_FEE_STROOPS);
    let now = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap()
        .as_secs();
    let Preconditions::Time(tb) = tx.cond else {
        panic!("time bounds")
    };
    assert!((now + 170..=now + 180).contains(&tb.max_time.0));
    let [op] = tx.operations.as_slice() else {
        panic!("one operation")
    };
    let OperationBody::Payment(p) = &op.body else {
        panic!("payment")
    };
    assert_eq!(p.destination, MuxedAccount::Ed25519(Uint256([7u8; 32])));
    assert_eq!(p.amount, 2_500_000);
    let Asset::CreditAlphanum4(a) = &p.asset else {
        panic!("alphanum4")
    };
    assert_eq!(&a.asset_code.0, b"USDC");
    assert_eq!(
        a.issuer,
        AccountId(XdrPublicKey::PublicKeyTypeEd25519(Uint256([9u8; 32])))
    );

    let path = format!("/api/v1/transactions/{STELLAR_TX}");
    let completed = server
        .mock("GET", path.as_str())
        .with_body(fixture("synthetic-stellar-completed.json"))
        .create_async()
        .await;
    assert!(matches!(
        c.get_transfer(&id).await.unwrap(),
        TransferStatus::Completed { tx_hash } if tx_hash.len() == 64
    ));
    completed.remove_async().await;
    server
        .mock("GET", path.as_str())
        .with_body(fixture("synthetic-aborted.json"))
        .create_async()
        .await;
    assert_eq!(
        c.get_transfer(&id).await.unwrap(),
        TransferStatus::Failed {
            reason: "aborted: Transaction was blocked by policy".into()
        }
    );
}

#[tokio::test]
async fn raw_stellar_transaction_from_a_role_vault_and_its_stages() {
    let mut server = mockito::Server::new_async().await;
    let (pem, public) = pem_key();
    let role_vault = Uuid::new_v4().to_string();
    let id = idempotence_id("trustee-action:1");
    let create = server
        .mock("POST", "/api/v1/transactions")
        .match_header("x-idempotence-id", id.to_string().as_str())
        .match_body(Matcher::Json(json!({
            "vault_id": role_vault,
            "signer_type": "api_signer",
            "type": "stellar_transaction",
            "note": "Pipeline update_mutable",
            "details": {
                "type": "stellar_raw_transaction",
                "chain": "stellar_testnet",
                "push_mode": "auto",
                "xdr_data": "AAAA",
            },
        })))
        .match_request(signature_is_valid(Arc::new(public)))
        .with_body(fixture("synthetic-aborted.json"))
        .expect(1)
        .create_async()
        .await;
    let c = client(&server.url(), &pem);
    let tx = RawStellarTx {
        vault_id: role_vault,
        network: "stellar_testnet".into(),
        xdr: "AAAA".into(),
        note: "Pipeline update_mutable".into(),
        idempotence_id: id,
    };
    assert_eq!(c.send_stellar_raw(&tx).await.unwrap(), STELLAR_TX);
    create.assert_async().await;

    let path = format!("/api/v1/transactions/{STELLAR_TX}");
    for (state, want) in [
        ("waiting_for_approval", RawTxStatus::WaitingApproval),
        ("signed", RawTxStatus::Signed),
        ("pushed_to_blockchain", RawTxStatus::Submitted),
        (
            "aborted",
            RawTxStatus::Rejected {
                reason: "Transaction was blocked by policy".into(),
            },
        ),
        (
            "error_pushing_to_blockchain",
            RawTxStatus::Failed {
                reason: "error_pushing_to_blockchain: Transaction was blocked by policy".into(),
            },
        ),
    ] {
        let m = server
            .mock("GET", path.as_str())
            .with_body(
                json!({ "id": STELLAR_TX, "state": state, "error": "Transaction was blocked by policy" })
                    .to_string(),
            )
            .create_async()
            .await;
        assert_eq!(c.get_raw(STELLAR_TX).await.unwrap(), want, "{state}");
        m.remove_async().await;
    }
    let m = server
        .mock("GET", path.as_str())
        .with_body(fixture("synthetic-stellar-completed.json"))
        .create_async()
        .await;
    assert!(
        matches!(c.get_raw(STELLAR_TX).await.unwrap(), RawTxStatus::Done { tx_hash } if tx_hash.len() == 64)
    );
    m.remove_async().await;

    let mut evm = tx.clone();
    evm.network = "evm_ethereum_hoodi".into();
    assert!(matches!(
        c.send_stellar_raw(&evm).await,
        Err(CustodyError::Rejected(_))
    ));
}

#[tokio::test]
async fn policy_refusal_is_definitive_and_not_retried() {
    let mut server = mockito::Server::new_async().await;
    let (pem, _) = pem_key();
    let m = server
        .mock("POST", "/api/v1/transactions")
        .with_status(400)
        .with_body(fixture("synthetic-policy-blocked.json"))
        .expect(1)
        .create_async()
        .await;
    let c = client(&server.url(), &pem);
    let err = c
        .send_transfer(&transfer(1, TO_EVM, USDC_EVM, "deposit:1:1"))
        .await
        .unwrap_err();
    assert!(matches!(err, CustodyError::Rejected(m) if m.contains("blocked by policy")));
    m.assert_async().await;
}

#[tokio::test]
async fn ambiguous_create_is_not_resent() {
    let mut server = mockito::Server::new_async().await;
    let (pem, _) = pem_key();
    let key = "deposit:1:9";
    let c = client(&server.url(), &pem);
    for (status, body) in [
        (503, String::new()),
        (409, String::new()),
        (200, "{}".into()),
    ] {
        let m = server
            .mock("POST", "/api/v1/transactions")
            .with_status(status)
            .with_body(body)
            .expect(1)
            .create_async()
            .await;
        let err = c
            .send_transfer(&transfer(1, TO_EVM, USDC_EVM, key))
            .await
            .unwrap_err();
        assert!(
            matches!(&err, CustodyError::Ambiguous { idempotence_id: id, .. } if *id == idempotence_id(key)),
            "{status}: {err:?}"
        );
        m.assert_async().await;
        m.remove_async().await;
    }
}

/// A create that reached the server but got no answer (timeout) or lost its connection is
/// `Ambiguous` and is sent exactly once: the transfer may exist, so no second create goes out.
#[tokio::test]
async fn create_timeout_or_dropped_connection_is_ambiguous_and_sent_once() {
    use tokio::io::AsyncReadExt;
    for hang in [true, false] {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("http://{}", listener.local_addr().unwrap());
        let accepted = Arc::new(AtomicUsize::new(0));
        let count = Arc::clone(&accepted);
        let server = tokio::spawn(async move {
            let mut open = Vec::new();
            loop {
                let (mut sock, _) = listener.accept().await.unwrap();
                count.fetch_add(1, Ordering::SeqCst);
                let mut buf = [0u8; 4096];
                let _ = sock.read(&mut buf).await;
                if hang {
                    open.push(sock);
                }
            }
        });
        let (pem, _) = pem_key();
        let c = FordefiClient::new(
            FordefiSettings {
                timeout: Duration::from_millis(300),
                ..settings(&url, &pem)
            },
            None,
        );
        let key = "deposit:1:77";
        let err = c
            .send_transfer(&transfer(1, TO_EVM, USDC_EVM, key))
            .await
            .unwrap_err();
        assert!(
            matches!(&err, CustodyError::Ambiguous { idempotence_id: id, .. } if *id == idempotence_id(key)),
            "hang={hang}: {err:?}"
        );
        tokio::time::sleep(Duration::from_millis(100)).await;
        assert_eq!(
            accepted.load(Ordering::SeqCst),
            1,
            "hang={hang}: not re-sent"
        );
        server.abort();
    }
}

#[tokio::test]
async fn rate_limits_and_status_server_errors_are_retried() {
    let mut server = mockito::Server::new_async().await;
    let (pem, _) = pem_key();
    let c = client(&server.url(), &pem);
    let limited = server
        .mock("POST", "/api/v1/transactions")
        .with_status(429)
        .expect(4)
        .create_async()
        .await;
    let err = c
        .send_transfer(&transfer(1, TO_EVM, USDC_EVM, "deposit:1:2"))
        .await
        .unwrap_err();
    assert!(matches!(err, CustodyError::Unavailable(_)), "{err:?}");
    limited.assert_async().await;

    let calls = Arc::new(AtomicUsize::new(0));
    let first = Arc::clone(&calls);
    let path = format!("/api/v1/transactions/{EVM_TX}");
    let failing = server
        .mock("GET", path.as_str())
        .match_request(move |_| first.fetch_add(1, Ordering::SeqCst) == 0)
        .with_status(503)
        .expect(1)
        .create_async()
        .await;
    let later = Arc::clone(&calls);
    let ok = server
        .mock("GET", path.as_str())
        .match_request(move |_| later.load(Ordering::SeqCst) > 0)
        .with_body(fixture("synthetic-evm-completed.json"))
        .expect(1)
        .create_async()
        .await;
    assert!(matches!(
        c.get_transfer(EVM_TX).await.unwrap(),
        TransferStatus::Completed { .. }
    ));
    failing.assert_async().await;
    ok.assert_async().await;
}

#[tokio::test]
async fn a_vault_other_than_the_configured_one_is_rejected() {
    let server = mockito::Server::new_async().await;
    let (pem, _) = pem_key();
    let c = client(&server.url(), &pem);
    let mut t = transfer(1, TO_EVM, USDC_EVM, "deposit:1:3");
    t.from_vault = Uuid::new_v4().to_string();
    assert!(matches!(
        c.send_transfer(&t).await.unwrap_err(),
        CustodyError::Rejected(_)
    ));
}

#[test]
fn every_served_chain_needs_complete_config() {
    let (pem, _) = pem_key();
    let chains = [(1, ChainKind::Evm), (2, ChainKind::Stellar)];
    let parse = |chains: &[(i64, ChainKind)], vars: &[(&str, &str)]| {
        FordefiSettings::parse(chains, |k| {
            vars.iter()
                .find(|(n, _)| *n == k)
                .map(|(_, v)| v.to_string())
        })
    };
    let stellar_vault = account(5);
    let full = [
        ("FORDEFI_API_USER_TOKEN", TOKEN),
        ("FORDEFI_API_SIGNING_KEY", pem.as_str()),
        ("CHAIN_1_FORDEFI_VAULT_ID", VAULT),
        ("CHAIN_1_FORDEFI_VAULT_ADDRESS", VAULT_EVM),
        ("CHAIN_1_FORDEFI_CHAIN", "evm_ethereum_hoodi"),
        ("CHAIN_2_FORDEFI_VAULT_ID", VAULT),
        ("CHAIN_2_FORDEFI_VAULT_ADDRESS", stellar_vault.as_str()),
        ("CHAIN_2_FORDEFI_CHAIN", "stellar_testnet"),
    ];
    assert_eq!(parse(&chains, &full).unwrap().chains.len(), 2);
    let err = parse(&[], &[]).err().unwrap().to_string();
    assert!(err.contains("FORDEFI_API_USER_TOKEN"), "{err}");
    for drop in 0..full.len() {
        let partial: Vec<_> = full
            .iter()
            .enumerate()
            .filter(|(i, _)| *i != drop)
            .map(|(_, v)| *v)
            .collect();
        let err = parse(&chains, &partial).err().unwrap().to_string();
        assert!(
            err.contains(full[drop].0),
            "without {}: {err}",
            full[drop].0
        );
    }
    let wrong_kind = [
        ("FORDEFI_API_USER_TOKEN", TOKEN),
        ("FORDEFI_API_SIGNING_KEY", pem.as_str()),
        ("CHAIN_2_FORDEFI_VAULT_ID", VAULT),
        ("CHAIN_2_FORDEFI_VAULT_ADDRESS", stellar_vault.as_str()),
        ("CHAIN_2_FORDEFI_CHAIN", "evm_ethereum_hoodi"),
    ];
    let stellar_only = [(2, ChainKind::Stellar)];
    assert!(parse(&stellar_only, &wrong_kind).is_err());
    let wrong_address = [
        ("FORDEFI_API_USER_TOKEN", TOKEN),
        ("FORDEFI_API_SIGNING_KEY", pem.as_str()),
        ("CHAIN_2_FORDEFI_VAULT_ID", VAULT),
        ("CHAIN_2_FORDEFI_VAULT_ADDRESS", VAULT_EVM),
        ("CHAIN_2_FORDEFI_CHAIN", "stellar_testnet"),
    ];
    assert!(parse(&stellar_only, &wrong_address).is_err());
}

#[tokio::test]
async fn users_and_groups_are_read_across_pages() {
    let mut server = mockito::Server::new_async().await;
    let (pem, _) = pem_key();
    let page = |n: &str| {
        Matcher::AllOf(vec![
            Matcher::UrlEncoded("page".into(), n.into()),
            Matcher::UrlEncoded("size".into(), "100".into()),
        ])
    };
    let user = |id: &str| json!({ "id": id, "user_type": "person", "state": "active", "email": format!("{id}@x.io"), "user_groups": [{ "id": "g1", "name": "pipeline-trustee", "users_count": 2 }] });
    let mut mocks = vec![];
    for (n, body) in [
        (
            "1",
            json!({ "total": 3, "page": 1, "size": 100, "users": [user("u1"), user("u2")] }),
        ),
        (
            "2",
            json!({ "total": 3, "page": 2, "size": 100, "users": [user("u3")] }),
        ),
    ] {
        mocks.push(
            server
                .mock("GET", "/api/v1/users")
                .match_query(page(n))
                .match_header("authorization", format!("Bearer {TOKEN}").as_str())
                .with_body(body.to_string())
                .expect(1)
                .create_async()
                .await,
        );
    }
    let c = client(&server.url(), &pem);
    let users = c.list_users().await.unwrap();
    let ids: Vec<_> = users.iter().map(|u| u.id.as_str()).collect();
    assert_eq!(ids, ["u1", "u2", "u3"]);
    assert_eq!(users[0].user_groups[0].id, "g1");
    for m in mocks {
        m.assert_async().await;
    }
}

#[tokio::test]
async fn a_user_without_user_groups_decodes_with_no_memberships() {
    use shared::fordefi::memberships::memberships;
    let mut server = mockito::Server::new_async().await;
    let (pem, _) = pem_key();
    let grouped = json!({ "id": "u1", "user_type": "person", "state": "active", "email": "u1@x.io", "user_groups": [{ "id": "g1", "name": "pipeline-trustee", "users_count": 1 }] });
    let bare = json!({ "id": "u2", "user_type": "person", "state": "active", "email": "u2@x.io" });
    let _m = server
        .mock("GET", "/api/v1/users")
        .match_query(Matcher::Any)
        .with_body(
            json!({ "total": 2, "page": 1, "size": 100, "users": [grouped, bare] }).to_string(),
        )
        .create_async()
        .await;
    let users = client(&server.url(), &pem).list_users().await.unwrap();
    let got = memberships(&users);
    assert_eq!(got.len(), 1);
    assert_eq!(got[0].fordefi_user_id, "u1");
}

#[tokio::test]
async fn a_short_or_misshapen_listing_is_an_error_not_an_empty_one() {
    let mut server = mockito::Server::new_async().await;
    let (pem, _) = pem_key();
    server
        .mock("GET", "/api/v1/users")
        .match_query(Matcher::Any)
        .with_body(json!({ "total": 5, "users": [] }).to_string())
        .create_async()
        .await;
    let c = client(&server.url(), &pem);
    assert!(c.list_users().await.is_err());
}

#[tokio::test]
async fn a_misshapen_user_listing_error_does_not_carry_the_emails() {
    let mut server = mockito::Server::new_async().await;
    let (pem, _) = pem_key();
    server
        .mock("GET", "/api/v1/users")
        .match_query(Matcher::Any)
        .with_body(
            json!({ "total": 1, "members": [{ "id": "u1", "email": "alice@example.com" }] })
                .to_string(),
        )
        .create_async()
        .await;
    let err = client(&server.url(), &pem).list_users().await.unwrap_err();
    assert!(!format!("{err:#}").contains("alice@example.com"), "{err:#}");
}

#[tokio::test]
async fn vault_access_follows_the_live_vault_group_shapes_and_fails_closed() {
    use shared::fordefi::memberships::vault_access;
    let mut server = mockito::Server::new_async().await;
    let (pem, _) = pem_key();
    let user = |id: &str, groups: serde_json::Value| json!({ "id": id, "user_type": "person", "state": "active", "email": format!("{id}@x.io"), "user_groups": groups });
    let ug = |id: &str| json!([{ "id": id, "name": id, "users_count": 1 }]);
    let users = json!({ "total": 4, "page": 1, "size": 100, "users": [
        user("in-group", ug("ug-trustee")), user("direct", json!([])),
        user("other", ug("ug-other")), user("in-open", ug("ug-trustee")) ] });
    let vault_groups = json!({ "total": 3, "page": 1, "size": 100, "vault_groups": [
        { "id": "vg-trustee", "name": "trustee", "vaults_count": { "count": 1, "has_more": false }, "state": "active",
          "permissions": { "access_permissions": { "access_type": "permitted",
            "user_groups": [{ "id": "ug-trustee", "name": "pipeline-trustee", "users_count": 2, "admins_count": 0, "state": "active" }],
            "users": [{ "id": "direct", "user_type": "person", "name": "D", "state": "active", "role": "trader", "activated_at": "x" }] } } },
        { "id": "vg-default", "name": "Default", "permissions": { "access_permissions": { "access_type": "all" } } },
        { "id": "vg-shared", "name": "shared", "permissions": { "access_permissions": { "access_type": "permitted" } } } ] });
    let vaults = json!({ "total": 4, "page": 1, "size": 100, "vaults": [
        { "id": "v-trustee", "vault_group": { "id": "vg-trustee" }, "vault_groups": [{ "id": "vg-trustee", "name": "trustee" }, { "id": "vg-shared", "name": "shared" }] },
        { "id": "v-open", "vault_groups": [{ "id": "vg-trustee" }, { "id": "vg-default" }] },
        { "id": "v-unlisted-group", "vault_groups": [{ "id": "vg-hidden" }] },
        { "id": "v-no-groups" } ] });
    for (path, body) in [
        ("/api/v1/users", users),
        ("/api/v1/vault-groups", vault_groups),
        ("/api/v1/vaults", vaults),
    ] {
        server
            .mock("GET", path)
            .match_query(Matcher::Any)
            .with_body(body.to_string())
            .create_async()
            .await;
    }
    let c = client(&server.url(), &pem);
    let (groups, listed) = (
        c.list_vault_groups().await.unwrap(),
        c.list_vaults().await.unwrap(),
    );
    assert_eq!(
        shared::fordefi::memberships::listed_vaults(&groups, &listed),
        ["v-trustee", "v-open"],
        "a vault in no listed vault group is not listed"
    );
    let (access, open) = vault_access(&c.list_users().await.unwrap(), &groups, &listed);
    let mut got: Vec<_> = access
        .iter()
        .map(|a| (a.vault_id.as_str(), a.fordefi_user_id.as_str()))
        .collect();
    got.sort_unstable();
    assert_eq!(
        got,
        [
            ("v-trustee", "direct"),
            ("v-trustee", "in-group"),
            ("v-trustee", "in-open")
        ]
    );
    assert_eq!(
        open.iter()
            .map(|o| (o.vault_id.as_str(), o.vault_group_name.as_str()))
            .collect::<Vec<_>>(),
        [("v-open", "Default")]
    );
}

#[test]
fn memberships_keep_active_people_with_an_email_lowercased() {
    use shared::fordefi::memberships::memberships;
    use shared::fordefi::{FordefiUser, FordefiUserGroup};
    let user = |id: &str, kind: &str, state: &str, email: Option<&str>| FordefiUser {
        id: id.into(),
        user_type: kind.into(),
        state: state.into(),
        email: email.map(Into::into),
        user_groups: vec![FordefiUserGroup {
            id: "g1".into(),
            name: "pipeline-trustee".into(),
        }],
    };
    let users = [
        user("u1", "person", "active", Some(" Alice@Example.COM ")),
        user("u2", "api_user", "active", Some("bot@example.com")),
        user("u3", "person", "disabled", Some("gone@example.com")),
        user("u4", "person", "active", None),
    ];
    let got = memberships(&users);
    assert_eq!(got.len(), 1);
    assert_eq!(got[0].email, "alice@example.com");
    assert_eq!(got[0].fordefi_user_id, "u1");
    assert_eq!(got[0].group_name, "pipeline-trustee");
}
