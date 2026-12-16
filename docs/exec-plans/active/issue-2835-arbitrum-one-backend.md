# #2835: Arbitrum One for the trustee backend

Arbitrum One (`42161`) is the EVM chain of the API and the worker; Hoodi (`560048`) is removed from
`.env.example`, `docs/references/backend.md` and `docs/e2e.md`. Config reference:
[backend.md "Arbitrum One (42161)"](../../references/backend.md#arbitrum-one-42161).

## Version check (task-time, 2026-12-16, read-only `https://arb1.arbitrum.io/rpc`)

- Every proxy's EIP-1967 implementation slot equals the implementation address in the issue
  (11 of 11).
- Every function selector and event topic bound by the worker and API (`sol!` blocks in
  `packages/worker/src`, `packages/shared/src`, `packages/api/src`) and by the trustee dashboard
  (the wallet-connect EVM ABIs: `accessManager`, `dealTokenFactory`, `loanRegistry`, `minter`,
  `riskCouncil`, `securityRegistry`) was searched as a PUSH constant in the deployed runtime
  bytecode of the implementations and the single-address contracts: 178 of 179 found, each in the
  contract that should hold it (e.g. `CashRepaid` 7-field and `repay` in PipelineMinter,
  `resolveFlag(uint256,uint256,uint8,bytes32)` and 15-field `setTerms`/`TermsSet` in
  PipelineSecurityRegistry, `InspectionRecorded` with variances and `RecordFlagged` in
  PipelineSecurityRecordNft, `coverageDetail` in PipelineSecurityRegistryReader, `mutableLoanData`
  in PipelineLoanRegistryReader, `bankCash`/`refHashSeen` in PipelineMinterReader, the
  AccessManager `schedule`/`execute`/`Operation*` set in AccessManager).
- The one miss, `ApprovalForAll(address,address,bool)`, is not a version difference: it sits only in
  the worker's ignore allow-list for the RecordNft (`SECURITY_REGISTRY_ALLOW_LISTED_TOPICS`), and
  0bbec7b's `setApprovalForAll` is a `pure` revert, so the event is never emitted.
- Result: the deployment matches 0bbec7b for everything the API, worker and trustee use. No runtime
  check is added.

## Start block

Creation transactions, found from each proxy's first `Upgraded` log and confirmed by the receipt's
`contractAddress`: WhitelistRegistry `533494738` (tx `0x136cb1ce02b06a6f3fb9943429d55684d41edded68061e01f5f42238d4bbc181`),
PipelineUSD `533494743`, StakedPipelineUSD `533494750`, PipelinePocket `533494757`,
PipelineLoanRegistry `533494764`, PipelineSecurityRecordNft `533494776`, PipelineSecurityRegistry
`533494784`, PipelineDealTokenFactory `533494796`, PipelineMinter `533494803`,
PipelineDepositManager `533494815`, PipelineWithdrawalQueue `533494821`.
`CHAIN_42161_EVM_START_BLOCK=533494738`.

As of the check the chain holds only setup logs (initialisers, authority, setters); no loan,
security, council or cash event exists on Arbitrum One yet.

## Indexer tuning

Per-chain overrides already exist (`CHAIN_<id>_EVM_INDEXER_POLLING_BLOCK_RANGE`, `…_POLLING_INTERVAL_MS`,
`…_LOG_CONFIRMATIONS_DELAY`, tested in `packages/worker/tests/indexer_tuning_overrides.rs`); no code
change. Documented 42161 values: 10000 / 1000 / 20. `arb1.arbitrum.io` limits: 100 000 blocks for a
multi-address `eth_getLogs`, 10 000 000 for one address; no archive state (historic `eth_getCode`
fails).

Review (2026-12-17): `eth_call` on `arb1.arbitrum.io` works ~1 800 blocks behind the head and fails
with `missing trie node` ~10 800 blocks behind. The loan mapper reads `mutableLoanData` at the event
block and a failure aborts `index_once`, so the documented RPC must be an archive node;
`.env.example` and backend.md now say so instead of suggesting the public endpoint.

## Start check (Stellar plus 42161)

The boot-time config parsers accept `CHAINS=99000001,42161` with the documented values:
`packages/api/tests/chains_config.rs` (`stellar_plus_arbitrum_one_boots_with_documented_keys`,
`ChainsConfig::from_env`) and `packages/worker/tests/arbitrum_one_config.rs`
(`IndexerSettings::all_from_env` with the 42161 tuning, `PricePollerSettings::all_from_env`).

## Owner decisions

- The LP app (`packages/frontend`) is not changed; EVM flows in the LP because of the config are
  acceptable, and `VITE_EVM_CHAIN_ID=42161` stays.
- No Arbitrum event exists yet to record as a fixture; the indexer-to-API proof for loans,
  securities, council operations and cash events relies on #2865 (anvil, chain `31337`, 0bbec7b
  contracts).

## Open

- Frontend defaults (`packages/frontend/src/lib/env.ts`, `packages/wallet-connect/src/evm/chains.ts`)
  and the trustee docs still name Hoodi; they belong to the dashboard issue (#2836).
