# References

External references and source documents for the Pipeline protocol.

## Source Documents

- [Initial Technical Spec (PRD)](../initial_spec.md) — Pipeline MVP Technical Specification v0.3.8 (original source of truth)
- [Smart Contract Design Spec v2.3](./smart-contracts.md) — Canonical smart contract specification; supersedes v0.3.8 contract descriptions
- [Bridge Backend Spec](./backend.md) — Bridge service scope, flows, data model, and API surface (v2.3)
- [CollateralRegistry events in `contract_logs`](./collateral-registry-events.md) — cross-arm (Stellar and EVM) stored shape of the 11 collateral-registry events
- [SecurityRegistry events and projection (Stellar and EVM)](./security-registry-events.md) — stored events, view snapshots, fold rule and projection tables of the Stellar (#1779) and EVM (#1938) SecurityRegistry indexers
- [AccessManager scheduled operations](./access-manager-events.md) — scheduled / canceled / executed events, the `access_manager_operations` table and the shared sync loop of the AccessManager indexer: Stellar with argument recovery from the transaction (#1921), EVM with the calldata from the event (#1939)
- [Mint Trust Model](./security.md) — Threat analysis, peer-protocol survey, and layered defence rationale for the PLUSD mint path (v2.3)

## Vendor Documentation

Links to be added as vendor selections are finalised:

- [Fordefi developer docs](https://docs.fordefi.com/developers/program-overview) and [API reference](https://docs.fordefi.com/api/openapi) — MPC custody for relayer-initiated USDC transfers on EVM and Stellar (#2465; client in [backend.md](./backend.md#custody-transfers-fordefi)); request shapes cross-checked against [FordefiHQ/api-examples](https://github.com/FordefiHQ/api-examples)
- USYC issuer integration docs (Hashnote / Circle)
- Sumsub KYC/KYB API docs
- Chainalysis Address Screening API docs
- Platts/Argus price feed API docs
- [MetalpriceAPI documentation](https://metalpriceapi.com/documentation) — precious-metal (XAU/XAG/…) USD spot & historical rates; backs the `metal_price` price provider
- [Flagpedia flagcdn](https://flagpedia.net/download/api) — keyless CDN used by the LP country select (#1715): `https://flagcdn.com/en/codes.json` (code to English name map, CORS `*`), flags at `https://flagcdn.com/{code}.svg` or `https://flagcdn.com/w40/{code}.png`; the service asks for a backlink and publishes no rate limit

## Stellar / Soroban

- [Soroban RPC documentation](https://developers.stellar.org/docs/data/apis/rpc) — `getEvents`, `getLatestLedger`, and pagination
- [pipeline-stellar-contracts](https://github.com/eq-lab/pipeline-stellar-contracts) — DepositManager, WithdrawalQueue, StakedPipelineUSD contracts; testnet IDs in `deployments/testnet.json`
- [Stellar Protocol Contracts — Generated Reference](../generated/stellar-protocol-contracts.md) — pre-#36 testnet snapshot (2026-06-10): manager interfaces and SAC facts; its contract ids are superseded — current ids and key map in [backend.md](./backend.md#stellar-contract-ids-and-signer-roles)
