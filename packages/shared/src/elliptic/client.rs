use anyhow::{Context, Result};
use async_trait::async_trait;
use serde_json::json;
use std::time::{SystemTime, UNIX_EPOCH};

use super::config::EllipticSettings;
use super::models::EllipticResponse;
use super::signing::sign_request;
use crate::kyt::{AmlProvider, KytProvider, ScreeningProvider, Verdict};

pub struct EllipticClient {
    http: reqwest::Client,
    settings: EllipticSettings,
}

impl EllipticClient {
    pub fn new(settings: EllipticSettings) -> Self {
        Self {
            http: crate::http_client::http_client(),
            settings,
        }
    }

    pub fn settings(&self) -> &EllipticSettings {
        &self.settings
    }

    /// Wallet exposure screening: `POST /v2/wallet/synchronous`.
    pub async fn screen_wallet(&self, address: &str) -> Result<(EllipticResponse, String)> {
        let body = json!({
            "subject": {
                "asset": self.settings.asset,
                "blockchain": self.settings.blockchain,
                "type": "address",
                "hash": address,
            },
            "type": "wallet_exposure",
        });
        self.post("/v2/wallet/synchronous", &body)
            .await
            .context("Elliptic wallet screening failed")
    }

    /// Source-of-funds transaction analysis: `POST /v2/analyses/synchronous`.
    pub async fn screen_transaction(
        &self,
        tx_hash: &str,
        output_address: &str,
        customer_reference: &str,
    ) -> Result<(EllipticResponse, String)> {
        let body = json!({
            "subject": {
                "output_type": "address",
                "asset": self.settings.asset,
                "blockchain": self.settings.blockchain,
                "type": "transaction",
                "hash": tx_hash,
                "output_address": output_address,
            },
            "type": "source_of_funds",
            "customer_reference": customer_reference,
        });
        self.post("/v2/analyses/synchronous", &body)
            .await
            .context("Elliptic transaction screening failed")
    }

    async fn post(
        &self,
        path: &str,
        body: &serde_json::Value,
    ) -> Result<(EllipticResponse, String)> {
        // Compact, no-space JSON — the exact bytes must match what is signed.
        let payload = serde_json::to_string(body).context("failed to serialize Elliptic body")?;
        let timestamp_ms = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .context("system clock error")?
            .as_millis() as u64;
        let signature = sign_request(
            &self.settings.api_secret,
            timestamp_ms,
            "POST",
            path,
            &payload,
        )?;

        let url = format!("{}{}", self.settings.base_url, path);
        let response = self
            .http
            .post(&url)
            .header("x-access-key", &self.settings.api_key)
            .header("x-access-sign", signature)
            .header("x-access-timestamp", timestamp_ms.to_string())
            .header("content-type", "application/json")
            .header("accept", "application/json")
            .body(payload)
            .send()
            .await
            .context("Elliptic request failed")?;

        if !response.status().is_success() {
            let status = response.status();
            let text = response.text().await.unwrap_or_default();
            anyhow::bail!("Elliptic {path} returned {status}: {text}");
        }

        let raw = response
            .text()
            .await
            .context("failed to read Elliptic response")?;
        let resp = serde_json::from_str::<EllipticResponse>(&raw)
            .context("failed to parse Elliptic response")?;
        if !resp.is_complete() {
            anyhow::bail!(
                "Elliptic {path} not complete: process_status={:?} error={:?}",
                resp.process_status,
                resp.error
            );
        }
        Ok((resp, raw))
    }

    fn verdict(&self, resp: Result<(EllipticResponse, String)>) -> Verdict {
        match resp {
            Ok((resp, raw)) => {
                let risky = self.settings.is_risky(&resp);
                Verdict::new(
                    resp.risk_score.unwrap_or(0.0) as f32,
                    resp.evaluation_detail,
                    risky,
                )
                .with_raw(raw)
            }
            Err(e) => Verdict::Unavailable(e),
        }
    }
}

impl ScreeningProvider for EllipticClient {
    fn name(&self) -> &'static str {
        "Elliptic"
    }

    // Stellar addresses are case-sensitive Strkeys — do NOT lowercase.
    fn profile_address(&self, sender: &str) -> String {
        sender.to_owned()
    }
}

#[async_trait]
impl AmlProvider for EllipticClient {
    async fn address_verdict(&self, address: &str) -> Verdict {
        self.verdict(self.screen_wallet(address).await)
    }
}

#[async_trait]
impl KytProvider for EllipticClient {
    async fn deposit_verdict(&self, tx_hash: &str, sender: &str) -> Verdict {
        self.verdict(self.screen_transaction(tx_hash, sender, sender).await)
    }
}
