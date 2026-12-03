// Intercepta (Web3 Antivirus) AML adapter for EVM and Stellar addresses and KYT adapter for EVM and Stellar transactions.
// spec: docs/superpowers/specs/2026-12-02-aml-kyt-providers-design.md#intercepta-aml-adapter
use std::collections::HashMap;
use std::sync::{Arc, Mutex, PoisonError};
use std::time::Duration;

use alloy_primitives::Address;
use anyhow::{anyhow, bail, Context, Result};
use async_trait::async_trait;
use reqwest::{RequestBuilder, StatusCode};
use serde::Deserialize;
use serde_json::{json, Value};
use stellar_strkey::{ed25519, Strkey};
use tokio::time::Instant;

use crate::chains::ChainKind;
use crate::kyt::{
    AmlProvider, KytProvider, NotIndexedYet, Permanent, RateLimited, Screening, ScreeningProvider,
    Verdict,
};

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
pub const KYT_DETECTORS: &[&str] = &[
    "POISONING_ATTACK",
    "TRANSFER_TO_POISONING_ADDRESS",
    "MALICIOUS_ADDRESS",
    "WALLET_DRAINER",
    "WALLET_DRAINER_APPROVE",
];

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
    pub kyt_mode: String,
    pub kyt_medium_flagged: bool,
    pub kyt_detectors: Vec<String>,
    pub kyt_not_indexed_window: Duration,
    pub kyt_not_indexed_backoff: Duration,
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
        // Blank is unset (the default list): a blank value must not switch a hard-fail list off.
        let list = |key: &str, known: &[&str], default: &[&str]| -> Result<Vec<String>> {
            let names: Vec<String> = match get(key) {
                Some(v) => v
                    .split(',')
                    .map(|s| s.trim().to_owned())
                    .filter(|s| !s.is_empty())
                    .collect(),
                None => default.iter().map(|s| (*s).to_owned()).collect(),
            };
            if names.is_empty() {
                bail!("{key} must name at least one entry");
            }
            if let Some(t) = names.iter().find(|t| !known.contains(&t.as_str())) {
                bail!(
                    "{key}: unknown name {t}, expected any of {}",
                    known.join(", ")
                );
            }
            Ok(names)
        };
        let hard_fail_traits = list(
            "INTERCEPTA_HARD_FAIL_TRAITS",
            KNOWN_TRAITS,
            DEFAULT_HARD_FAIL_TRAITS,
        )?;
        let kyt_detectors = list("INTERCEPTA_KYT_DETECTORS", KYT_DETECTORS, KYT_DETECTORS)?;
        let kyt_mode = get("INTERCEPTA_KYT_MODE").map_or(Ok("quick".to_owned()), |v| {
            match v.to_lowercase().as_str() {
                m @ ("quick" | "deep") => Ok(m.to_owned()),
                _ => Err(anyhow!("INTERCEPTA_KYT_MODE={v}: expected quick or deep")),
            }
        })?;
        let kyt_medium_flagged = match get("INTERCEPTA_KYT_MEDIUM").map(|v| v.to_lowercase()) {
            None => true,
            Some(v) if v == "flagged" => true,
            Some(v) if v == "clear" => false,
            Some(v) => bail!("INTERCEPTA_KYT_MEDIUM={v}: expected flagged or clear"),
        };
        let secs = |key: &str, v: f64| {
            Duration::try_from_secs_f64(v).with_context(|| format!("{key} is out of range"))
        };
        let rate = num("INTERCEPTA_REQUESTS_PER_MINUTE", 30.0)?;
        if rate == 0.0 {
            bail!("INTERCEPTA_REQUESTS_PER_MINUTE must be above 0");
        }
        if get("INTERCEPTA_STELLAR_QUERY").is_some() {
            bail!("INTERCEPTA_STELLAR_QUERY is no longer used: Stellar AML calls the vendor's /extension/stellar/account/ path with no network parameter (#2427); remove it");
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
            kyt_mode,
            kyt_medium_flagged,
            kyt_detectors,
            kyt_not_indexed_window: secs(
                "INTERCEPTA_KYT_NOT_INDEXED_SECS",
                num("INTERCEPTA_KYT_NOT_INDEXED_SECS", 120.0)?,
            )?,
            kyt_not_indexed_backoff: secs(
                "INTERCEPTA_KYT_NOT_INDEXED_BACKOFF_SECS",
                num("INTERCEPTA_KYT_NOT_INDEXED_BACKOFF_SECS", 30.0)?,
            )?,
        })
    }

    pub fn map_kyt(&self, raw: String) -> Result<(bool, Screening)> {
        #[derive(Deserialize)]
        struct Traits {
            traits: Vec<Value>,
        }
        #[derive(Deserialize)]
        struct Detectors {
            detectors: Vec<Value>,
        }
        #[derive(Deserialize)]
        #[serde(rename_all = "camelCase")]
        struct TxResult {
            risk_level: String,
            initiator: Traits,
            scan_transaction: Detectors,
        }
        let r: TxResult =
            serde_json::from_str(&raw).context("failed to parse Intercepta KYT response")?;
        let (score, risky) = match r.risk_level.as_str() {
            "Low" => (0.0, false),
            "Medium" => (50.0, self.kyt_medium_flagged),
            "High" => (100.0, true),
            other => bail!("Intercepta KYT: unknown riskLevel {other}"),
        };
        let traits = trait_names(&r.initiator.traits)?;
        // A detector is `{"code": ..., "description": ...}` (vendor guide example, guide-evm-kyt-high.json).
        // A detector without a code is a shape we do not know, so the result is unavailable, not clear.
        let codes = r
            .scan_transaction
            .detectors
            .iter()
            .map(|d| {
                d["code"]
                    .as_str()
                    .context("Intercepta detector without a code")
            })
            .collect::<Result<Vec<_>>>()?;
        let detector_hit = codes
            .iter()
            .any(|code| self.kyt_detectors.iter().any(|c| c == code));
        let flagged = risky || detector_hit || self.hard_fail(&traits);
        Ok((
            flagged,
            Screening {
                score,
                signals: json!({
                    "mode": self.kyt_mode,
                    "riskLevel": r.risk_level,
                    "traits": r.initiator.traits,
                    "detectors": r.scan_transaction.detectors,
                }),
                raw: Some(raw),
            },
        ))
    }

    fn hard_fail(&self, traits: &[&str]) -> bool {
        traits
            .iter()
            .any(|n| self.hard_fail_traits.iter().any(|h| h == n))
    }

    pub fn map(&self, deep: bool, raw: String) -> Result<(bool, Screening)> {
        #[derive(Deserialize)]
        #[serde(rename_all = "camelCase")]
        struct ScanResult {
            toxic_score: f64,
            traits: Vec<Value>,
            details: Option<Value>,
        }
        let r: ScanResult =
            serde_json::from_str(&raw).context("failed to parse Intercepta response")?;
        let flagged = r.toxic_score >= self.threshold || self.hard_fail(&trait_names(&r.traits)?);
        let scan = if deep { "deep" } else { "quick" };
        let mut signals = json!({ "scan": scan, "traits": r.traits });
        if let Some(details) = r.details {
            signals["details"] = details;
        }
        Ok((
            flagged,
            Screening {
                score: r.toxic_score as f32,
                signals,
                raw: Some(raw),
            },
        ))
    }
}

fn success(path: &str, status: StatusCode, body: String) -> Result<String> {
    if !status.is_success() {
        bail!("Intercepta {path} returned {status}: {body}");
    }
    Ok(body)
}

// Only the vendor's own codes are permanent (#2404): a bare 404 or 422 (a wrong base URL, a proxy,
// another validation error) is retried and alerts like any other `Unavailable`.
fn is_permanent_kyt_error(status: StatusCode, body: &str) -> bool {
    let Ok(v) = serde_json::from_str::<Value>(body) else {
        return false;
    };
    let code = v["response"]["code"].as_str().or(v["code"].as_str());
    matches!(
        (status, code),
        (StatusCode::NOT_FOUND, Some("TRANSACTION_NOT_FOUND"))
            | (
                StatusCode::UNPROCESSABLE_ENTITY,
                Some("INITIATOR_NOT_VERIFIED")
            )
    )
}

fn trait_names(traits: &[Value]) -> Result<Vec<&str>> {
    traits
        .iter()
        .map(|t| {
            t["name"]
                .as_str()
                .context("Intercepta trait without a name")
        })
        .collect()
}

struct Cached {
    at: Instant,
    deep: bool,
    flagged: bool,
    screening: Screening,
}

impl Cached {
    fn verdict(&self) -> Verdict {
        verdict(self.flagged, self.screening.clone())
    }
}

type Slot = Arc<tokio::sync::Mutex<Option<Cached>>>;

// shortcut: an entry leaves only on the hash's next answer, so a deposit the relayer stops retrying
// mid-window stays until restart; prune by age if deposits can leave the unverified queue unscreened.
struct NotIndexed {
    first: Instant,
    due: Instant,
    backoff: Duration,
}

// A request's 429 count; it resets on its next other answer, on the final 429, or when the request has
// not come back within `RATE_LIMIT_FORGET` after its due time.
struct RateLimit {
    count: u32,
    due: Instant,
}

const RATE_LIMIT_FORGET: Duration = Duration::from_secs(600);

struct Inner {
    http: reqwest::Client,
    settings: InterceptaSettings,
    next_call: Mutex<Instant>,
    rate_limited: Mutex<HashMap<String, RateLimit>>,
    cache: Mutex<HashMap<String, Slot>>,
    not_indexed: Mutex<HashMap<String, NotIndexed>>,
}

#[derive(Clone)]
pub struct InterceptaClient(Arc<Inner>, ChainKind);

fn stellar_account(address: &str) -> Result<String> {
    let key = match Strkey::from_string(address) {
        Ok(Strkey::PublicKeyEd25519(k)) => k,
        Ok(Strkey::MuxedAccountEd25519(m)) => ed25519::PublicKey(m.ed25519),
        Ok(Strkey::Contract(c)) => return Ok(c.to_string().as_str().to_owned()),
        _ => bail!("Intercepta screens Stellar G…, M… and C… addresses only, not {address}"),
    };
    Ok(key.to_string().as_str().to_owned())
}

fn verdict(flagged: bool, s: Screening) -> Verdict {
    if flagged {
        Verdict::Flagged(s)
    } else {
        Verdict::Clear(s)
    }
}

impl InterceptaClient {
    pub fn new(settings: InterceptaSettings) -> Self {
        Self(
            Arc::new(Inner {
                http: crate::http_client::http_client_with(settings.timeout),
                settings,
                next_call: Mutex::new(Instant::now()),
                rate_limited: Mutex::default(),
                cache: Mutex::default(),
                not_indexed: Mutex::default(),
            }),
            ChainKind::Evm,
        )
    }

    pub fn for_chain(&self, kind: ChainKind) -> Self {
        Self(Arc::clone(&self.0), kind)
    }

    fn subject(&self, address: &str) -> Result<String> {
        match self.1 {
            ChainKind::Evm => Ok(format!(
                "{:#x}",
                address
                    .parse::<Address>()
                    .context("Intercepta on an EVM chain screens EVM addresses only")?
            )),
            ChainKind::Stellar => stellar_account(address),
        }
    }

    pub async fn screen(&self, address: &str, deep: bool) -> Verdict {
        let addr = match self.subject(address) {
            Ok(a) => a,
            Err(e) => return Verdict::Unavailable(e),
        };
        let slot = self.slot(&addr);
        let mut slot = slot.lock().await;
        if slot
            .as_ref()
            .is_some_and(|c| c.at.elapsed() >= self.0.settings.cache_ttl)
        {
            *slot = None;
        }
        if let Some(c) = slot
            .as_ref()
            .filter(|c| c.deep || !(deep || self.escalates(c)))
        {
            return c.verdict();
        }
        if !deep && slot.is_none() {
            match self.scan(&addr, false).await {
                Ok(c) if !self.escalates(&c) => return slot.insert(c).verdict(),
                Ok(c) => *slot = Some(c),
                Err(e) => return Verdict::Unavailable(e),
            }
        }
        match self.scan(&addr, true).await {
            Ok(c) => slot.insert(c).verdict(),
            Err(e) => Verdict::Unavailable(e),
        }
    }

    fn escalates(&self, c: &Cached) -> bool {
        !c.flagged && f64::from(c.screening.score) >= self.0.settings.deep_scan_score
    }

    fn slot(&self, addr: &str) -> Slot {
        let ttl = self.0.settings.cache_ttl;
        let mut cache = self.0.cache.lock().unwrap_or_else(PoisonError::into_inner);
        cache.retain(|_, s| {
            Arc::strong_count(s) > 1
                || s.try_lock()
                    .is_ok_and(|c| c.as_ref().is_some_and(|c| c.at.elapsed() < ttl))
        });
        Arc::clone(cache.entry(addr.to_owned()).or_default())
    }

    async fn scan(&self, addr: &str, deep: bool) -> Result<Cached> {
        let s = &self.0.settings;
        let (network, path) = match (self.1, deep) {
            (ChainKind::Evm, false) => ("", "quick-scan"),
            (ChainKind::Evm, true) => ("", "toxic-score"),
            (ChainKind::Stellar, false) => ("stellar/", "quick-scan"),
            (ChainKind::Stellar, true) => ("stellar/", "deep-scan"),
        };
        let url = format!("{}/v2/extension/{network}account/{addr}/{path}", s.base_url);
        let (status, body) = self.call(&url, path, || self.0.http.get(&url)).await?;
        let (flagged, screening) = s.map(deep, success(path, status, body)?)?;
        Ok(Cached {
            at: Instant::now(),
            deep,
            flagged,
            screening,
        })
    }

    pub async fn screen_transaction(&self, chain: &str, hash: &str) -> Result<(bool, Screening)> {
        let s = &self.0.settings;
        let url = format!("{}/v2/extension/kyt/transaction", s.base_url);
        let payload = json!({ "transactionHash": hash, "mode": s.kyt_mode });
        let request = || {
            self.0
                .http
                .post(&url)
                .query(&[("chainId", chain)])
                .json(&payload)
        };
        let path = "kyt/transaction";
        let key = format!("{chain}:{hash}");
        let pending = |due: Instant| NotIndexedYet(due.saturating_duration_since(Instant::now()));
        if let Some(r) = self
            .not_indexed()
            .get(&key)
            .filter(|r| r.due > Instant::now())
        {
            return Err(pending(r.due).into());
        }
        let (status, body) = self.call(&key, path, request).await?;
        let mut not_indexed = self.not_indexed();
        if status == StatusCode::CONFLICT {
            let now = Instant::now();
            let r = not_indexed.entry(key.clone()).or_insert(NotIndexed {
                first: now,
                due: now,
                backoff: s.kyt_not_indexed_backoff,
            });
            if r.first.elapsed() < s.kyt_not_indexed_window {
                r.due = now + r.backoff;
                r.backoff *= 2;
                return Err(pending(r.due).into());
            }
        }
        not_indexed.remove(&key);
        drop(not_indexed);
        if is_permanent_kyt_error(status, &body) {
            return Err(
                anyhow!(Permanent).context(format!("Intercepta {path} returned {status}: {body}"))
            );
        }
        s.map_kyt(success(path, status, body)?)
    }

    fn not_indexed(&self) -> std::sync::MutexGuard<'_, HashMap<String, NotIndexed>> {
        self.0
            .not_indexed
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
    }

    // A 429 never sleeps (#2444): the request key is parked until Retry-After (else `backoff_429`·2ⁿ) and
    // the call answers a `RateLimited` `Unavailable` at once; the relayer's next tick after that retries it.
    // Other requests go on. The 429 after `retries_429` parked ones is a plain `Unavailable`, as before.
    async fn call(
        &self,
        key: &str,
        path: &str,
        request: impl Fn() -> RequestBuilder,
    ) -> Result<(StatusCode, String)> {
        let s = &self.0.settings;
        let now = Instant::now();
        if let Some(r) = self.rate_limited().get(key).filter(|r| r.due > now) {
            return Err(RateLimited(r.due - now).into());
        }
        self.wait_turn().await;
        let resp = request()
            .header("X-API-KEY", &s.api_key)
            .send()
            .await
            .with_context(|| format!("Intercepta {path} request failed"))?;
        let status = resp.status();
        let retry_after = resp
            .headers()
            .get(reqwest::header::RETRY_AFTER)
            .and_then(|v| v.to_str().ok()?.parse().ok())
            .map(Duration::from_secs);
        let body = resp
            .text()
            .await
            .context("failed to read Intercepta response")?;
        let mut limited = self.rate_limited();
        if status != StatusCode::TOO_MANY_REQUESTS {
            limited.remove(key);
            return Ok((status, body));
        }
        let now = Instant::now();
        limited.retain(|_, r| r.due + RATE_LIMIT_FORGET > now);
        let count = limited.get(key).map_or(0, |r| r.count) + 1;
        if count > s.retries_429 {
            limited.remove(key);
            bail!("Intercepta {path} returned {status} {count} times in a row: {body}");
        }
        let wait = retry_after.unwrap_or(s.backoff_429 * 2u32.pow(count - 1));
        limited.insert(
            key.to_owned(),
            RateLimit {
                count,
                due: now + wait,
            },
        );
        Err(anyhow!(RateLimited(wait))
            .context(format!("Intercepta {path} returned {status}: {body}")))
    }

    fn rate_limited(&self) -> std::sync::MutexGuard<'_, HashMap<String, RateLimit>> {
        self.0
            .rate_limited
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
    }

    async fn wait_turn(&self) {
        let at = {
            let mut next = self
                .0
                .next_call
                .lock()
                .unwrap_or_else(PoisonError::into_inner);
            let at = (*next).max(Instant::now());
            *next = at + self.0.settings.min_interval;
            at
        };
        tokio::time::sleep_until(at).await;
    }
}

impl ScreeningProvider for InterceptaClient {
    fn name(&self) -> &'static str {
        "Intercepta"
    }

    fn profile_address(&self, sender: &str) -> String {
        match self.1 {
            ChainKind::Evm => sender.to_lowercase(),
            ChainKind::Stellar => stellar_account(sender).unwrap_or_else(|_| sender.to_owned()),
        }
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

#[derive(Clone)]
pub struct InterceptaKyt {
    client: InterceptaClient,
    kind: ChainKind,
    chain: String,
}

impl InterceptaKyt {
    pub fn new(client: InterceptaClient, chain_id: i64, kind: ChainKind) -> Self {
        let chain = match kind {
            ChainKind::Evm => chain_id.to_string(),
            ChainKind::Stellar => "stellar".to_owned(),
        };
        Self {
            client,
            kind,
            chain,
        }
    }
}

impl ScreeningProvider for InterceptaKyt {
    fn name(&self) -> &'static str {
        "Intercepta"
    }

    fn profile_address(&self, sender: &str) -> String {
        match self.kind {
            ChainKind::Evm => sender.to_lowercase(),
            ChainKind::Stellar => sender.to_owned(),
        }
    }
}

#[async_trait]
impl KytProvider for InterceptaKyt {
    async fn deposit_verdict(&self, tx_hash: &str, _sender: &str) -> Verdict {
        let hex = match self.kind {
            ChainKind::Evm => tx_hash.strip_prefix("0x"),
            ChainKind::Stellar => Some(tx_hash),
        };
        if !hex.is_some_and(|h| h.len() == 64 && h.bytes().all(|b| b.is_ascii_hexdigit())) {
            return Verdict::Unavailable(anyhow!(
                "Intercepta KYT: {tx_hash} is not a {} transaction hash",
                self.kind.label()
            ));
        }
        match self.client.screen_transaction(&self.chain, tx_hash).await {
            Ok((flagged, s)) => verdict(flagged, s),
            Err(e) => Verdict::Unavailable(e),
        }
    }
}
