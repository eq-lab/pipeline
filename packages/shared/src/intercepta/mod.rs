// Intercepta (Web3 Antivirus) AML adapter for EVM addresses: Quick/Deep Scan, verdict mapping, one queue, short cache.
// spec: docs/superpowers/specs/2026-12-02-aml-kyt-providers-design.md#intercepta-aml-adapter
use std::collections::HashMap;
use std::sync::{Arc, Mutex, PoisonError};
use std::time::Duration;

use alloy_primitives::Address;
use anyhow::{bail, Context, Result};
use async_trait::async_trait;
use reqwest::StatusCode;
use serde::Deserialize;
use serde_json::{json, Value};
use tokio::time::Instant;

use crate::kyt::{AmlProvider, Screening, ScreeningProvider, Verdict};

// shortcut: only the trait names seen in the 2026-12 trial responses; extend when the vendor publishes its list.
pub const KNOWN_TRAITS: &[&str] = &[
    "known_scammer",
    "sanction_address",
    "blacklist",
    "sanction_address_communication",
    "fake_phishing_transfer",
    "non_kyc_transfers",
];
const DEFAULT_HARD_FAIL_TRAITS: &[&str] = &["sanction_address", "known_scammer", "blacklist"];

#[derive(Clone)]
pub struct InterceptaSettings {
    pub api_key: String,
    pub base_url: String,
    pub threshold: f64,
    pub deep_scan_score: f64,
    pub hard_fail_traits: Vec<String>,
    pub timeout: Duration,
    pub min_interval: Duration,
    pub cache_ttl: Duration,
    pub retries_429: u32,
    pub backoff_429: Duration,
}

impl InterceptaSettings {
    pub fn from_env() -> Result<Self> {
        Self::parse(|k| std::env::var(k).ok())
    }

    pub fn parse(env: impl Fn(&str) -> Option<String>) -> Result<Self> {
        let get = |key: &str| {
            env(key)
                .map(|v| v.trim().to_owned())
                .filter(|v| !v.is_empty())
        };
        let num = |key: &str, default: f64| -> Result<f64> {
            let v = get(key)
                .map_or(Ok(default), |v| v.parse::<f64>())
                .with_context(|| format!("{key} must be a number"))?;
            if !v.is_finite() || v < 0.0 {
                bail!("{key} must be a non-negative number");
            }
            Ok(v)
        };
        // Blank is unset (the default list): a blank value must not switch the sanction hard-fail off.
        let hard_fail_traits: Vec<String> = match get("INTERCEPTA_HARD_FAIL_TRAITS") {
            Some(v) => v
                .split(',')
                .map(|s| s.trim().to_owned())
                .filter(|s| !s.is_empty())
                .collect(),
            None => DEFAULT_HARD_FAIL_TRAITS
                .iter()
                .map(|s| (*s).to_owned())
                .collect(),
        };
        if hard_fail_traits.is_empty() {
            bail!("INTERCEPTA_HARD_FAIL_TRAITS must name at least one trait");
        }
        if let Some(t) = hard_fail_traits
            .iter()
            .find(|t| !KNOWN_TRAITS.contains(&t.as_str()))
        {
            bail!(
                "INTERCEPTA_HARD_FAIL_TRAITS: unknown trait {t}, expected any of {}",
                KNOWN_TRAITS.join(", ")
            );
        }
        let secs = |key: &str, v: f64| {
            Duration::try_from_secs_f64(v).with_context(|| format!("{key} is out of range"))
        };
        let rate = num("INTERCEPTA_REQUESTS_PER_MINUTE", 30.0)?;
        if rate == 0.0 {
            bail!("INTERCEPTA_REQUESTS_PER_MINUTE must be above 0");
        }
        Ok(Self {
            api_key: get("INTERCEPTA_API_KEY")
                .context("required env var INTERCEPTA_API_KEY is not set")?,
            base_url: get("INTERCEPTA_BASE_URL")
                .unwrap_or_else(|| "https://api.web3antivirus.io/api/public".into()),
            threshold: num("INTERCEPTA_SCORE_THRESHOLD", 70.0)?,
            deep_scan_score: num("INTERCEPTA_DEEP_SCAN_SCORE", 30.0)?,
            hard_fail_traits,
            timeout: secs(
                "INTERCEPTA_TIMEOUT_SECS",
                num("INTERCEPTA_TIMEOUT_SECS", 60.0)?,
            )?,
            min_interval: secs("INTERCEPTA_REQUESTS_PER_MINUTE", 60.0 / rate)?,
            cache_ttl: secs(
                "INTERCEPTA_CACHE_SECS",
                num("INTERCEPTA_CACHE_SECS", 300.0)?,
            )?,
            retries_429: 3,
            backoff_429: Duration::from_secs(15),
        })
    }

    pub fn map(&self, deep: bool, raw: String) -> Result<(bool, Screening)> {
        #[derive(Deserialize)]
        #[serde(rename_all = "camelCase")]
        struct ScanResult {
            toxic_score: f64,
            traits: Vec<Value>,
        }
        let r: ScanResult =
            serde_json::from_str(&raw).context("failed to parse Intercepta response")?;
        let names = r
            .traits
            .iter()
            .map(|t| {
                t["name"]
                    .as_str()
                    .context("Intercepta trait without a name")
            })
            .collect::<Result<Vec<_>>>()?;
        let flagged = r.toxic_score >= self.threshold
            || names
                .iter()
                .any(|n| self.hard_fail_traits.iter().any(|h| h == n));
        let scan = if deep { "deep" } else { "quick" };
        Ok((
            flagged,
            Screening {
                score: r.toxic_score as f32,
                signals: json!({ "scan": scan, "traits": r.traits }),
                raw: Some(raw),
            },
        ))
    }
}

struct Cached {
    at: Instant,
    deep: bool,
    flagged: bool,
    screening: Screening,
}

struct Inner {
    http: reqwest::Client,
    settings: InterceptaSettings,
    next_call: tokio::sync::Mutex<Instant>,
    cache: Mutex<HashMap<Address, Cached>>,
}

#[derive(Clone)]
pub struct InterceptaClient(Arc<Inner>);

fn verdict(flagged: bool, s: Screening) -> Verdict {
    if flagged {
        Verdict::Flagged(s)
    } else {
        Verdict::Clear(s)
    }
}

impl InterceptaClient {
    pub fn new(settings: InterceptaSettings) -> Self {
        Self(Arc::new(Inner {
            http: crate::http_client::http_client_with(settings.timeout),
            settings,
            next_call: tokio::sync::Mutex::new(Instant::now()),
            cache: Mutex::default(),
        }))
    }

    pub async fn screen(&self, address: &str, deep: bool) -> Verdict {
        let addr = match address.parse::<Address>() {
            Ok(a) => a,
            Err(e) => {
                return Verdict::Unavailable(
                    anyhow::Error::new(e).context("Intercepta screens EVM addresses only"),
                )
            }
        };
        if let Some(v) = self.cached(&addr, deep) {
            return v;
        }
        match self.screen_uncached(&addr, deep).await {
            Ok((deep, flagged, s)) => {
                let ttl = self.0.settings.cache_ttl;
                let mut cache = self.0.cache.lock().unwrap_or_else(PoisonError::into_inner);
                cache.retain(|_, c| c.at.elapsed() < ttl);
                cache.insert(
                    addr,
                    Cached {
                        at: Instant::now(),
                        deep,
                        flagged,
                        screening: s.clone(),
                    },
                );
                verdict(flagged, s)
            }
            Err(e) => Verdict::Unavailable(e),
        }
    }

    fn cached(&self, addr: &Address, deep: bool) -> Option<Verdict> {
        let cache = self.0.cache.lock().unwrap_or_else(PoisonError::into_inner);
        let c = cache
            .get(addr)
            .filter(|c| c.at.elapsed() < self.0.settings.cache_ttl && (c.deep || !deep))?;
        Some(verdict(c.flagged, c.screening.clone()))
    }

    async fn screen_uncached(&self, addr: &Address, deep: bool) -> Result<(bool, bool, Screening)> {
        let (flagged, s) = self.scan(addr, deep).await?;
        if deep || flagged || f64::from(s.score) < self.0.settings.deep_scan_score {
            return Ok((deep, flagged, s));
        }
        let (flagged, s) = self.scan(addr, true).await?;
        Ok((true, flagged, s))
    }

    async fn scan(&self, addr: &Address, deep: bool) -> Result<(bool, Screening)> {
        let s = &self.0.settings;
        let path = if deep { "toxic-score" } else { "quick-scan" };
        let url = format!("{}/v2/extension/account/{addr:#x}/{path}", s.base_url);
        let mut retries = 0;
        loop {
            self.wait_turn().await;
            let resp = self
                .0
                .http
                .get(&url)
                .header("X-API-KEY", &s.api_key)
                .send()
                .await
                .with_context(|| format!("Intercepta {path} request failed"))?;
            let status = resp.status();
            let body = resp
                .text()
                .await
                .context("failed to read Intercepta response")?;
            if status == StatusCode::TOO_MANY_REQUESTS && retries < s.retries_429 {
                tokio::time::sleep(s.backoff_429 * 2u32.pow(retries)).await;
                retries += 1;
                continue;
            }
            if !status.is_success() {
                bail!("Intercepta {path} returned {status}: {body}");
            }
            return s.map(deep, body);
        }
    }

    async fn wait_turn(&self) {
        let mut next = self.0.next_call.lock().await;
        tokio::time::sleep_until(*next).await;
        *next = Instant::now() + self.0.settings.min_interval;
    }
}

impl ScreeningProvider for InterceptaClient {
    fn name(&self) -> &'static str {
        "Intercepta"
    }

    fn profile_address(&self, sender: &str) -> String {
        sender.to_lowercase()
    }
}

#[async_trait]
impl AmlProvider for InterceptaClient {
    async fn address_verdict(&self, address: &str) -> Verdict {
        self.screen(address, false).await
    }

    async fn profile_verdict(&self, address: &str) -> Verdict {
        self.screen(address, true).await
    }
}
