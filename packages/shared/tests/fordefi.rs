// Fordefi custody adapter against synthetic-* fixtures shaped from Fordefi's published API examples; no live calls.
// spec: docs/references/backend.md#custody-transfers-fordefi
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Arc;
use std::time::Duration;

use base64::{engine::general_purpose::STANDARD, Engine};
use mockito::Matcher;
use ring::rand::SystemRandom;
use ring::signature::{
    EcdsaKeyPair, KeyPair, UnparsedPublicKey, ECDSA_P256_SHA256_ASN1,
    ECDSA_P256_SHA256_ASN1_SIGNING,
};
use serde_json::json;
use shared::chains::ChainKind;
use shared::custody::{CustodyError, CustodyTransfer, Transfer, TransferStatus};
use shared::fordefi::{FordefiClient, FordefiSettings};
use uuid::Uuid;

const TOKEN: &str = "api-user-token";
const VAULT: &str = "3f1e5b52-2b5c-4d8e-9a71-0c6f2a9d4e11";
const USDC_EVM: &str = "0x1c7d4b196cb0c7b01d743fbc6116a902379c7238";
const TO_EVM: &str = "0x00000000000000000000000000000000000000aa";
const EVM_TX: &str = "0b6f0f43-6a8e-4c6f-9a55-3b1f6a1c2d10";
const STELLAR_TX: &str = "7d1c2e9a-1f0b-4b8e-8d3c-5a6b7c8d9e01";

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
        ("CHAIN_1_FORDEFI_CHAIN", "evm_ethereum_hoodi".to_owned()),
        ("CHAIN_2_FORDEFI_VAULT_ID", VAULT.to_owned()),
        ("CHAIN_2_FORDEFI_CHAIN", "stellar_testnet".to_owned()),
    ];
    let chains = [(1, ChainKind::Evm), (2, ChainKind::Stellar)];
    let s = FordefiSettings::parse(&chains, |k| {
        vars.iter().find(|(n, _)| *n == k).map(|(_, v)| v.clone())
    })
    .unwrap()
    .unwrap();
    FordefiSettings {
        backoff: Duration::from_millis(10),
        ..s
    }
}

fn transfer(chain_id: i64, to: &str, asset: &str, key: Uuid) -> Transfer {
    Transfer {
        chain_id,
        from_vault: VAULT.to_owned(),
        to_address: to.to_owned(),
        asset: asset.to_owned(),
        amount: "2500000".to_owned(),
        idempotency_key: key,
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

#[tokio::test]
async fn evm_erc20_send_is_signed_idempotent_and_polls_to_completed() {
    let mut server = mockito::Server::new_async().await;
    let (pem, public) = pem_key();
    let key = Uuid::new_v4();
    let create = server
        .mock("POST", "/api/v1/transactions")
        .match_header("authorization", format!("Bearer {TOKEN}").as_str())
        .match_header("x-idempotence-id", key.to_string().as_str())
        .match_body(Matcher::Json(json!({
            "vault_id": VAULT,
            "signer_type": "api_signer",
            "type": "evm_transaction",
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
    let c = FordefiClient::new(settings(&server.url(), &pem));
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
async fn stellar_classic_usdc_send_and_failed_state() {
    let mut server = mockito::Server::new_async().await;
    let (pem, public) = pem_key();
    let (to, issuer) = (account(7), account(9));
    let create = server
        .mock("POST", "/api/v1/transactions")
        .match_body(Matcher::Json(json!({
            "vault_id": VAULT,
            "signer_type": "api_signer",
            "type": "stellar_transaction",
            "details": {
                "type": "stellar_transfer",
                "push_mode": "auto",
                "to": { "type": "address", "address": to },
                "asset_identifier": {
                    "type": "stellar",
                    "details": {
                        "type": "classic_asset",
                        "chain": "stellar_testnet",
                        "code": "USDC",
                        "issuer": { "chain": "stellar_testnet", "base32_repr": issuer },
                    },
                },
                "value": { "type": "value", "value": "2500000" },
            },
        })))
        .match_request(signature_is_valid(Arc::new(public)))
        .with_body(fixture("synthetic-aborted.json"))
        .expect(1)
        .create_async()
        .await;
    let path = format!("/api/v1/transactions/{STELLAR_TX}");
    let c = FordefiClient::new(settings(&server.url(), &pem));
    let id = c
        .send_transfer(&transfer(2, &to, &format!("USDC:{issuer}"), Uuid::new_v4()))
        .await
        .unwrap();
    create.assert_async().await;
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
    let c = FordefiClient::new(settings(&server.url(), &pem));
    let err = c
        .send_transfer(&transfer(1, TO_EVM, USDC_EVM, Uuid::new_v4()))
        .await
        .unwrap_err();
    assert!(matches!(err, CustodyError::Rejected(m) if m.contains("blocked by policy")));
    m.assert_async().await;
}

#[tokio::test]
async fn server_errors_and_rate_limits_retry_with_the_same_idempotency_key() {
    let mut server = mockito::Server::new_async().await;
    let (pem, _) = pem_key();
    let key = Uuid::new_v4();
    let id_header = key.to_string();
    let calls = Arc::new(AtomicUsize::new(0));
    let first = Arc::clone(&calls);
    let failing = server
        .mock("POST", "/api/v1/transactions")
        .match_header("x-idempotence-id", id_header.as_str())
        .match_request(move |_| first.fetch_add(1, Ordering::SeqCst) == 0)
        .with_status(503)
        .expect(1)
        .create_async()
        .await;
    let later = Arc::clone(&calls);
    let ok = server
        .mock("POST", "/api/v1/transactions")
        .match_header("x-idempotence-id", id_header.as_str())
        .match_request(move |_| later.load(Ordering::SeqCst) > 0)
        .with_body(fixture("synthetic-evm-created.json"))
        .expect(1)
        .create_async()
        .await;
    let c = FordefiClient::new(settings(&server.url(), &pem));
    let t = transfer(1, TO_EVM, USDC_EVM, key);
    assert_eq!(c.send_transfer(&t).await.unwrap(), EVM_TX);
    failing.assert_async().await;
    ok.assert_async().await;

    failing.remove_async().await;
    ok.remove_async().await;
    let limited = server
        .mock("POST", "/api/v1/transactions")
        .with_status(429)
        .expect(4)
        .create_async()
        .await;
    let err = c.send_transfer(&t).await.unwrap_err();
    assert!(matches!(err, CustodyError::Unavailable(_)), "{err:?}");
    limited.assert_async().await;
}

#[test]
fn partial_config_fails_fast_and_none_is_off() {
    let (pem, _) = pem_key();
    let chains = [(1, ChainKind::Evm), (2, ChainKind::Stellar)];
    let parse = |vars: &[(&str, &str)]| {
        FordefiSettings::parse(&chains, |k| {
            vars.iter()
                .find(|(n, _)| *n == k)
                .map(|(_, v)| v.to_string())
        })
    };
    assert!(parse(&[]).unwrap().is_none());
    let full = [
        ("FORDEFI_API_USER_TOKEN", TOKEN),
        ("FORDEFI_API_SIGNING_KEY", pem.as_str()),
        ("CHAIN_1_FORDEFI_VAULT_ID", VAULT),
        ("CHAIN_1_FORDEFI_CHAIN", "evm_ethereum_hoodi"),
    ];
    assert!(parse(&full).unwrap().is_some());
    for drop in 0..full.len() {
        let partial: Vec<_> = full
            .iter()
            .enumerate()
            .filter(|(i, _)| *i != drop)
            .map(|(_, v)| *v)
            .collect();
        assert!(parse(&partial).is_err(), "without {}", full[drop].0);
    }
    let wrong_kind = [
        ("FORDEFI_API_USER_TOKEN", TOKEN),
        ("FORDEFI_API_SIGNING_KEY", pem.as_str()),
        ("CHAIN_2_FORDEFI_VAULT_ID", VAULT),
        ("CHAIN_2_FORDEFI_CHAIN", "evm_ethereum_hoodi"),
    ];
    assert!(parse(&wrong_kind).is_err());
}
