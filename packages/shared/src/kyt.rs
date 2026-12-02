// AML (address) and KYT (transaction) provider seams; Elliptic (Stellar) implements both, Intercepta (EVM) AML only, Crystal (EVM) KYT only.
// spec: docs/superpowers/specs/2026-12-02-aml-kyt-providers-design.md
use async_trait::async_trait;
use serde_json::Value;

#[derive(Debug, Clone)]
pub struct Screening {
    pub score: f32,
    pub signals: Value,
    pub raw: Option<String>,
}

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

pub(crate) fn parse_flag(raw: Option<&str>, default: bool) -> bool {
    raw.map_or(default, |v| {
        matches!(v.to_lowercase().as_str(), "1" | "true" | "yes")
    })
}

#[cfg(test)]
mod tests {
    use super::parse_flag;

    #[test]
    fn defaults_and_truthy_values() {
        assert!(parse_flag(None, true));
        assert!(!parse_flag(None, false));
        for v in ["1", "true", "TRUE", "Yes"] {
            assert!(parse_flag(Some(v), false), "{v}");
        }
        for v in ["0", "false", "no", "", "garbage"] {
            assert!(!parse_flag(Some(v), true), "{v}");
        }
    }
}
