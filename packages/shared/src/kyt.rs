// AML (address) and KYT (transaction) provider seams; Intercepta (EVM and Stellar) AML and KYT.
// spec: docs/superpowers/specs/2026-12-02-aml-kyt-providers-design.md
use async_trait::async_trait;
use serde_json::Value;

#[derive(Debug, Clone)]
pub struct Screening {
    pub score: f32,
    pub signals: Value,
    pub raw: Option<String>,
}

#[derive(Debug, thiserror::Error)]
#[error(
    "the provider gives the same answer on every retry, so the transfer is left for manual review"
)]
pub struct Permanent;

#[derive(Debug, thiserror::Error)]
#[error("the provider has not indexed the transaction yet, retry due in {0:?}")]
pub struct NotIndexedYet(pub std::time::Duration);

// A 429 still inside its retry budget (#2444): retried on a later tick, outside the provider-failing alert.
#[derive(Debug, thiserror::Error)]
#[error("the provider rate-limited the request, retry due in {0:?}")]
pub struct RateLimited(pub std::time::Duration);

#[derive(Debug)]
pub enum Verdict {
    Clear(Screening),
    Flagged(Screening),
    Unavailable(anyhow::Error),
}

impl Verdict {
    pub fn new(score: f32, signals: Value, flagged: bool) -> Self {
        let s = Screening {
            score,
            signals,
            raw: None,
        };
        if flagged {
            Self::Flagged(s)
        } else {
            Self::Clear(s)
        }
    }

    pub fn with_raw(mut self, body: String) -> Self {
        if let Self::Clear(s) | Self::Flagged(s) = &mut self {
            s.raw = Some(body);
        }
        self
    }

    pub fn into_result(self) -> anyhow::Result<(f32, Value, bool)> {
        match self {
            Self::Clear(s) => Ok((s.score, s.signals, false)),
            Self::Flagged(s) => Ok((s.score, s.signals, true)),
            Self::Unavailable(e) => Err(e),
        }
    }
}

pub trait ScreeningProvider: Send + Sync {
    fn name(&self) -> &'static str;
    fn profile_address(&self, sender: &str) -> String;
}

#[async_trait]
pub trait AmlProvider: ScreeningProvider {
    async fn address_verdict(&self, address: &str) -> Verdict;

    async fn profile_verdict(&self, address: &str) -> Verdict {
        self.address_verdict(address).await
    }
}

#[async_trait]
pub trait KytProvider: ScreeningProvider {
    async fn deposit_verdict(&self, tx_hash: &str, sender: &str) -> Verdict;
}
