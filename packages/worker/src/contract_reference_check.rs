// Compares the contract addresses each configured contract stores with the addresses in the env.
// Logs only, with view calls only: it never fails startup and never sends a transaction (#3001).
// spec: docs/RELIABILITY.md#contract-reference-check
use std::collections::BTreeMap;
use std::time::Duration;

use alloy::primitives::{b256, keccak256, Address, B256, U256};
use alloy::providers::{Provider, ProviderBuilder, RootProvider};
use alloy::rpc::types::TransactionRequest;
use alloy::sol;
use alloy::sol_types::SolCall;
use alloy::transports::http::{Client, Http};
use anyhow::Context;

use crate::evm_http::evm_rpc_client;
use crate::indexer::config::{IndexerJobSettings, IndexerSettings, StellarIndexerSettings};
use crate::indexer::stellar::loan_registry_reader::{expect_map, map_entry, simulate_view};
use crate::indexer::stellar::rpc::StellarRpc;
use crate::indexer::stellar::security_registry_views::decode_address;
use crate::trustee_tx_status::secs_from_env;

pub const DEFAULT_INTERVAL_SECS: u64 = 3600;

/// `(holder, getter, expected)`: `getter` on the contract configured under the env key suffix
/// `holder` must return the address configured under `expected`.
type Reference = (&'static str, &'static str, &'static str);

const ACCESS_MANAGER: &str = "ACCESS_MANAGER_ADDRESS";
const DEAL_TOKEN_FACTORY: &str = "DEAL_TOKEN_FACTORY_ADDRESS";
const DEPOSIT_MANAGER: &str = "DEPOSIT_MANAGER_ADDRESS";
const LOAN_REGISTRY: &str = "LOAN_REGISTRY_ADDRESS";
const LOAN_REGISTRY_READER: &str = "LOAN_REGISTRY_READER_ADDRESS";
const MINTER: &str = "MINTER_ADDRESS";
const PLUSD: &str = "PLUSD_ADDRESS";
const POCKET: &str = "POCKET_ADDRESS";
const SECURITY_RECORD_NFT: &str = "SECURITY_RECORD_NFT_ADDRESS";
const SECURITY_REGISTRY: &str = "SECURITY_REGISTRY_ADDRESS";
const SECURITY_REGISTRY_READER: &str = "SECURITY_REGISTRY_READER_ADDRESS";
const STAKED_PLUSD: &str = "STAKED_PLUSD_ADDRESS";
const WITHDRAWAL_QUEUE: &str = "WITHDRAWAL_QUEUE_ADDRESS";
const WITHDRAWAL_QUEUE_WALLET: &str = "WITHDRAWAL_QUEUE_WALLET_ADDRESS";

/// `view.field` reads one field of the struct that `view` returns.
const STELLAR_REFERENCES: &[Reference] = &[
    (DEAL_TOKEN_FACTORY, "loan_registry", LOAN_REGISTRY),
    (DEAL_TOKEN_FACTORY, "get_owner", ACCESS_MANAGER),
    (MINTER, "addresses_config.loan_registry", LOAN_REGISTRY),
    (MINTER, "addresses_config.factory", DEAL_TOKEN_FACTORY),
    (MINTER, "addresses_config.pocket", POCKET),
    (MINTER, "addresses_config.staked_plusd", STAKED_PLUSD),
    (MINTER, "addresses_config.plusd", PLUSD),
    (MINTER, "get_owner", ACCESS_MANAGER),
    (LOAN_REGISTRY, "minter", MINTER),
    (LOAN_REGISTRY, "pocket", POCKET),
    (LOAN_REGISTRY, "staked_plusd", STAKED_PLUSD),
    (LOAN_REGISTRY, "get_owner", ACCESS_MANAGER),
    (SECURITY_REGISTRY, "loan_registry", LOAN_REGISTRY),
    (SECURITY_REGISTRY, "get_owner", ACCESS_MANAGER),
    (POCKET, "plusd", PLUSD),
    (POCKET, "get_owner", ACCESS_MANAGER),
    (STAKED_PLUSD, "query_asset", PLUSD),
    (STAKED_PLUSD, "get_owner", ACCESS_MANAGER),
    (DEPOSIT_MANAGER, "share", PLUSD),
    (DEPOSIT_MANAGER, "get_owner", ACCESS_MANAGER),
    (WITHDRAWAL_QUEUE, "share", PLUSD),
    (WITHDRAWAL_QUEUE, "custodian", WITHDRAWAL_QUEUE_WALLET),
    (WITHDRAWAL_QUEUE, "get_owner", ACCESS_MANAGER),
    (PLUSD, "admin", ACCESS_MANAGER),
];

/// The Minter has no named getters: `extsload.<n>` reads field `n` of its storage struct through
/// its `extsload` view, as `PipelineMinterReader` does (pipeline-contracts@0bbec7b).
const EVM_REFERENCES: &[Reference] = &[
    (DEAL_TOKEN_FACTORY, "loanRegistry", LOAN_REGISTRY),
    (DEAL_TOKEN_FACTORY, "authority", ACCESS_MANAGER),
    (MINTER, "extsload.0", PLUSD),
    (MINTER, "extsload.1", STAKED_PLUSD),
    (MINTER, "extsload.2", LOAN_REGISTRY),
    (MINTER, "extsload.6", DEAL_TOKEN_FACTORY),
    (MINTER, "authority", ACCESS_MANAGER),
    (LOAN_REGISTRY, "authority", ACCESS_MANAGER),
    (LOAN_REGISTRY_READER, "loanRegistry", LOAN_REGISTRY),
    (LOAN_REGISTRY_READER, "stakedPlUsd", STAKED_PLUSD),
    (SECURITY_REGISTRY, "loanRegistry", LOAN_REGISTRY),
    (SECURITY_REGISTRY, "recordNft", SECURITY_RECORD_NFT),
    (SECURITY_REGISTRY, "authority", ACCESS_MANAGER),
    (SECURITY_RECORD_NFT, "securityRegistry", SECURITY_REGISTRY),
    (SECURITY_RECORD_NFT, "authority", ACCESS_MANAGER),
    (
        SECURITY_REGISTRY_READER,
        "securityRegistry",
        SECURITY_REGISTRY,
    ),
    (SECURITY_REGISTRY_READER, "recordNft", SECURITY_RECORD_NFT),
    (STAKED_PLUSD, "asset", PLUSD),
    (STAKED_PLUSD, "minter", MINTER),
    (STAKED_PLUSD, "authority", ACCESS_MANAGER),
    (DEPOSIT_MANAGER, "plUsd", PLUSD),
    (DEPOSIT_MANAGER, "authority", ACCESS_MANAGER),
    (WITHDRAWAL_QUEUE, "plUsd", PLUSD),
    (WITHDRAWAL_QUEUE, "authority", ACCESS_MANAGER),
    (PLUSD, "authority", ACCESS_MANAGER),
];

/// `MinterStorageLocation` of the vendored `MinterUpgradeable.sol`.
const MINTER_STORAGE: B256 =
    b256!("1cb61fb8c91dfac98430b399e1cf1804c4c3862229ec367a9bc71c2a7e5cc100");

sol! {
    function extsload(bytes32 slot) external view returns (bytes32);
}

enum Source {
    Stellar(StellarRpc),
    Evm(RootProvider<Http<Client>>),
}

impl Source {
    async fn read(&self, contract: &str, getter: &str) -> anyhow::Result<String> {
        match self {
            Self::Stellar(rpc) => {
                let (view, field) = match getter.split_once('.') {
                    Some((view, field)) => (view, Some(field)),
                    None => (getter, None),
                };
                let (value, _) = simulate_view(rpc, contract, view, vec![]).await?;
                let Some(field) = field else {
                    return decode_address(&value);
                };
                let map = expect_map(&value, view)?;
                decode_address(map_entry(&map, field).context("field missing")?)
            }
            Self::Evm(provider) => {
                let to: Address = contract.parse()?;
                let data = match getter.strip_prefix("extsload.") {
                    Some(field) => {
                        let slot = U256::from_be_bytes(MINTER_STORAGE.0)
                            + U256::from(field.parse::<u8>()?);
                        extsloadCall { slot: slot.into() }.abi_encode()
                    }
                    None => keccak256(format!("{getter}()"))[..4].to_vec(),
                };
                let out = provider
                    .call(&TransactionRequest::default().to(to).input(data.into()))
                    .await?;
                anyhow::ensure!(out.len() == 32, "returned {} bytes, not 32", out.len());
                Ok(Address::from_slice(&out[12..]).to_checksum(None))
            }
        }
    }
}

#[derive(Debug, PartialEq, Eq)]
enum Outcome {
    Match,
    Mismatch(String),
    Unchecked(String),
}

struct Chain {
    id: i64,
    env_prefix: String,
    references: &'static [Reference],
    contracts: BTreeMap<&'static str, String>,
    source: Source,
}

impl Chain {
    async fn check(&self) -> Vec<(Reference, Outcome)> {
        let mut outcomes = Vec::new();
        for &(holder, getter, expected) in self.references {
            let (Some(contract), Some(configured)) =
                (self.contracts.get(holder), self.contracts.get(expected))
            else {
                continue;
            };
            let outcome = match self.source.read(contract, getter).await {
                Ok(held) if held == *configured => Outcome::Match,
                Ok(held) => Outcome::Mismatch(held),
                Err(e) => Outcome::Unchecked(format!("{e:#}")),
            };
            outcomes.push(((holder, getter, expected), outcome));
        }
        outcomes
    }

    async fn check_and_log(&self) {
        let (chain_id, prefix) = (self.id, &self.env_prefix);
        let (mut matched, mut mismatched, mut unchecked) = (0, 0, 0);
        for ((holder, getter, expected), outcome) in self.check().await {
            let env_var = format!("{prefix}{expected}");
            let configured = &self.contracts[expected];
            let holder_env_var = format!("{prefix}{holder}");
            let holder = &self.contracts[holder];
            match outcome {
                Outcome::Match => matched += 1,
                Outcome::Mismatch(held) => {
                    mismatched += 1;
                    tracing::error!(
                        chain_id, %env_var, %configured, %held, %holder_env_var, %holder, getter,
                        "contract reference mismatch"
                    );
                }
                Outcome::Unchecked(error) => {
                    unchecked += 1;
                    tracing::warn!(
                        chain_id, %env_var, %configured, %holder_env_var, %holder, getter, %error,
                        "contract reference unchecked"
                    );
                }
            }
        }
        tracing::info!(
            chain_id,
            matched,
            mismatched,
            unchecked,
            "contract reference check done"
        );
    }
}

fn configured<const N: usize>(
    entries: [(&'static str, Option<String>); N],
) -> BTreeMap<&'static str, String> {
    entries
        .into_iter()
        .filter_map(|(key, address)| Some((key, address?)))
        .collect()
}

fn stellar_chain(s: StellarIndexerSettings) -> Chain {
    Chain {
        id: s.chain_id,
        env_prefix: format!("CHAIN_{}_STELLAR_INDEXER_", s.chain_id),
        references: STELLAR_REFERENCES,
        source: Source::Stellar(StellarRpc::new(&s.rpc_url)),
        contracts: configured([
            (ACCESS_MANAGER, s.access_manager_id),
            (DEAL_TOKEN_FACTORY, s.deal_token_factory_id),
            (DEPOSIT_MANAGER, Some(s.deposit_manager_id)),
            (LOAN_REGISTRY, s.loan_registry_id),
            (MINTER, s.minter_id),
            (PLUSD, s.plusd_id),
            (POCKET, s.pocket_id),
            (SECURITY_REGISTRY, s.security_registry_id),
            (STAKED_PLUSD, Some(s.staked_plusd_id)),
            (WITHDRAWAL_QUEUE, Some(s.withdrawal_queue_id)),
            (WITHDRAWAL_QUEUE_WALLET, s.withdrawal_queue_wallet_id),
        ]),
    }
}

fn evm_chain(s: IndexerJobSettings) -> anyhow::Result<Chain> {
    let url = s.eth_rpc_url.parse().context("invalid RPC URL")?;
    let checksum = |a: Address| a.to_checksum(None);
    let canonical = |raw: String| raw.trim().parse().map_or(raw, checksum);
    let security = s.security_registry;
    Ok(Chain {
        id: s.chain_id,
        env_prefix: format!("CHAIN_{}_EVM_INDEXER_", s.chain_id),
        references: EVM_REFERENCES,
        source: Source::Evm(ProviderBuilder::new().on_client(evm_rpc_client(url))),
        contracts: configured([
            (ACCESS_MANAGER, s.access_manager_address.map(checksum)),
            (
                DEAL_TOKEN_FACTORY,
                s.deal_token_factory_address.map(canonical),
            ),
            (DEPOSIT_MANAGER, Some(canonical(s.deposit_manager_address))),
            (LOAN_REGISTRY, Some(canonical(s.loan_registry_address))),
            (
                LOAN_REGISTRY_READER,
                Some(checksum(s.loan_registry_reader_address)),
            ),
            (MINTER, Some(canonical(s.minter_address))),
            (PLUSD, s.plusd_address.map(checksum)),
            (
                SECURITY_RECORD_NFT,
                security.map(|r| checksum(r.record_nft)),
            ),
            (SECURITY_REGISTRY, security.map(|r| checksum(r.registry))),
            (
                SECURITY_REGISTRY_READER,
                security.map(|r| checksum(r.reader)),
            ),
            (STAKED_PLUSD, Some(canonical(s.staked_plusd_address))),
            (
                WITHDRAWAL_QUEUE,
                Some(canonical(s.withdrawal_queue_address)),
            ),
        ]),
    })
}

/// Spawns one check loop per configured chain; the first check runs at once.
pub fn spawn_contract_reference_checks() {
    let settings = match IndexerSettings::all_from_env() {
        Ok(settings) => settings,
        Err(e) => {
            tracing::warn!("contract references unchecked: {e:#}");
            return;
        }
    };
    let interval = Duration::from_secs(secs_from_env(
        "CONTRACT_REFERENCE_CHECK_INTERVAL_SECS",
        DEFAULT_INTERVAL_SECS,
    ));
    for s in settings {
        let chain_id = s.chain_id();
        let chain = match s {
            IndexerSettings::Stellar(s) => stellar_chain(s),
            IndexerSettings::Evm(s) => match evm_chain(s) {
                Ok(chain) => chain,
                Err(e) => {
                    tracing::warn!(chain_id, "contract references unchecked: {e:#}");
                    continue;
                }
            },
        };
        tracing::info!(chain_id, ?interval, "contract reference check started");
        tokio::spawn(async move {
            let mut ticker = tokio::time::interval(interval);
            loop {
                ticker.tick().await;
                chain.check_and_log().await;
            }
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use base64::{engine::general_purpose::STANDARD, Engine};
    use serde_json::{json, Value};
    use stellar_strkey::Contract;
    use stellar_xdr::curr::{Limits, ScMap, ScMapEntry, ScVal, WriteXdr};

    use crate::stellar::tx::{address_contract, symbol};

    async fn check(
        source: impl Fn(&str) -> Source,
        references: &'static [Reference],
        contracts: BTreeMap<&'static str, String>,
        status: usize,
        result: Value,
    ) -> Vec<Outcome> {
        let mut server = mockito::Server::new_async().await;
        let _node = server
            .mock("POST", "/")
            .with_status(status)
            .with_header("content-type", "application/json")
            .with_body_from_request(move |req| {
                if status != 200 {
                    return b"unavailable".to_vec();
                }
                let body: Value = serde_json::from_slice(req.body().unwrap()).unwrap();
                json!({ "jsonrpc": "2.0", "id": body["id"], "result": result })
                    .to_string()
                    .into_bytes()
            })
            .create_async()
            .await;
        let chain = Chain {
            id: 1,
            env_prefix: String::new(),
            references,
            contracts,
            source: source(&server.url()),
        };
        chain.check().await.into_iter().map(|(_, o)| o).collect()
    }

    fn contract(n: u8) -> Contract {
        Contract([n; 32])
    }

    async fn stellar(references: &'static [Reference], status: usize, held: ScVal) -> Vec<Outcome> {
        let id = |n| contract(n).to_string().to_string();
        let xdr = STANDARD.encode(held.to_xdr(Limits::none()).unwrap());
        check(
            |url| Source::Stellar(StellarRpc::new(url)),
            references,
            BTreeMap::from([
                (DEAL_TOKEN_FACTORY, id(1)),
                (MINTER, id(2)),
                (LOAN_REGISTRY, id(3)),
            ]),
            status,
            json!({ "latestLedger": 1, "results": [{ "xdr": xdr }] }),
        )
        .await
    }

    #[tokio::test]
    async fn stellar_match_mismatch_and_rpc_failure() {
        const FACTORY: &[Reference] = &[(DEAL_TOKEN_FACTORY, "loan_registry", LOAN_REGISTRY)];
        let held = |n| address_contract(&contract(n));
        assert_eq!(stellar(FACTORY, 200, held(3)).await, [Outcome::Match]);
        assert_eq!(
            stellar(FACTORY, 200, held(9)).await,
            [Outcome::Mismatch(contract(9).to_string().to_string())]
        );
        for failed in [
            stellar(FACTORY, 500, held(3)).await,
            stellar(FACTORY, 200, ScVal::Void).await,
        ] {
            assert!(matches!(failed[..], [Outcome::Unchecked(_)]), "{failed:?}");
        }
    }

    #[tokio::test]
    async fn stellar_struct_field_is_compared() {
        const FIELD: &[Reference] = &[(MINTER, "addresses_config.loan_registry", LOAN_REGISTRY)];
        let config = |n| {
            let entry = ScMapEntry {
                key: symbol("loan_registry"),
                val: address_contract(&contract(n)),
            };
            ScVal::Map(Some(ScMap(vec![entry].try_into().unwrap())))
        };
        assert_eq!(stellar(FIELD, 200, config(3)).await, [Outcome::Match]);
        assert!(matches!(
            stellar(FIELD, 200, config(9)).await[..],
            [Outcome::Mismatch(_)]
        ));
    }

    #[tokio::test]
    async fn evm_match_mismatch_and_rpc_failure() {
        const REFERENCES: &[Reference] = &[
            (DEAL_TOKEN_FACTORY, "loanRegistry", LOAN_REGISTRY),
            (MINTER, "extsload.2", LOAN_REGISTRY),
        ];
        let address = |n| Address::repeat_byte(n).to_checksum(None);
        let run = |status, result| {
            check(
                |url| {
                    let client = evm_rpc_client(url.parse().unwrap());
                    Source::Evm(ProviderBuilder::new().on_client(client))
                },
                REFERENCES,
                BTreeMap::from([
                    (DEAL_TOKEN_FACTORY, address(1)),
                    (MINTER, address(2)),
                    (LOAN_REGISTRY, address(0xab)),
                ]),
                status,
                result,
            )
        };
        let word = |n| json!(Address::repeat_byte(n).into_word());
        assert_eq!(run(200, word(0xab)).await, [Outcome::Match, Outcome::Match]);
        assert_eq!(
            run(200, word(9)).await,
            [Outcome::Mismatch(address(9)), Outcome::Mismatch(address(9))]
        );
        for failed in [run(500, word(0xab)).await, run(200, json!("0x")).await] {
            assert!(
                matches!(failed[..], [Outcome::Unchecked(_), Outcome::Unchecked(_)]),
                "{failed:?}"
            );
        }
    }
}
