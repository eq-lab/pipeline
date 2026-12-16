# #2851: EVM ABIs and decoders aligned with pipeline-contracts@0bbec7b

Source of truth: `packages/shared/vendor/pipeline-contracts/` (interface and contract sources copied
verbatim from `pipeline-contracts@0bbec7b`; the commit is recorded once in `COMMIT`, the Arbitrum One
addresses in `deployments/arbitrum-v1.json`).

## Functions absent from 0bbec7b and what replaces them on EVM

| Hoodi-era function | 0bbec7b on EVM | Trustee / dashboard |
| --- | --- | --- |
| `approveInspection` / `InspectionApproved` | No approval step. `PipelineSecurityRecordNft.recordInspection` emits `InspectionRecorded` with `varianceReferenceBps`, `variancePreviousBps`, `varianceGradeBps` and `outOfTolerance`; the NFT calls `SecurityRegistry.applyInspection(…, flagged, countedRecordId)`, which sets `flaggedBy` and emits `RecordFlagged`. The worker fold flags records from `RecordFlagged` and from out-of-tolerance `InspectionRecorded`. | Not offered on EVM (the trustee has no EVM approve-inspection action). Flags are cleared through `resolveFlag(recordId, inspectionId, outcome, reasonHash)`. |
| `cancelYield` | No replacement. Yield is booked once per epoch by `mintYield(amount)` → `YieldBooked(epoch indexed, amount)` and vests through `YieldVesting`; there is nothing to cancel. | Not offered on EVM (no trustee action exists). |
| `recordIncome` | No replacement in the Minter. Bank income reaches the vault as yield through `mintYield` (`YieldBooked`). | Hidden on EVM: the Bank income tab shows no **Book income** button and reads "Booking bank income is not offered on {chain}: the deployed contracts have no recordIncome." Stellar is unchanged. |

`amendEconomics(uint256,uint32,uint64)` (selector `0x00b14774`) is deployed and stays offered on EVM.

## Done in this branch

- Vendored 0bbec7b sources and the Arbitrum One deployment.
- Worker: 7-field `CashRepaid`, `LossAbsorbed`, `PaymentUnrecorded`, `LoanWrittenDown`,
  `InspectionRecorded` with variances, new `RecordFlagged`; AccessManager calldata decoder on the
  0bbec7b function set.
- API: audit log and repayment listing for the 0bbec7b rows.
- Trustee / wallet-connect: `resolveFlag` 4-argument call (`0xa74e813c`) with the flagging inspection id.

## Done in #2862

- Worker: `InspectionApproved` decoder, its test helper and the `flagged_approval_*` test removed;
  the EVM flag tests use `InspectionRecorded` + `RecordFlagged`. The EVM collateral-registry
  decoders, `CHAIN_<id>_EVM_INDEXER_COLLATERAL_REGISTRY_ADDRESS` and the security-only trap are
  removed. The worker guard has no `PENDING_REMOVAL` list any more. Stellar is unchanged
  (`SECURITY_STELLAR_ONLY_EVENT_NAMES` names the Stellar-only `SecurityInspectionApproved`).
- Wallet-connect: `readEvmMinterRepayment` reads the 0bbec7b `MinterStorage.repayments` slot through
  `extsload` only; the Hoodi `repayment(uint256,uint256)` view attempt is removed.
- The two "unidentified topics" are not events. Both are 32-byte PUSH constants the compiler
  precomputed for dynamic-array storage, found in the deployed implementation bytecode:
  - `0x11f1c03a15a3d0deb3bff6550eb399286b40ad26152fbca257f3055c0be53d25` =
    `keccak256(MinterStorageLocation + 7)`, the data slot of `MinterStorage.custodians`
    (`src/minter/MinterUpgradeable.sol`, field 7).
  - `0x04740657e99201cd862b0302c7a40019092d3ffef105b779f9c33fc592da17a5` =
    `keccak256(SecurityRecordNftStorageLocation + 3)`, the data slot of
    `SecurityRecordNftStorage.inspectors` (`EnumerableSet.AddressSet._values`,
    `src/PipelineSecurityRecordNft.sol`, field 3).
  No log carries them, so there is nothing to decode.

## Open (blocking the issue)

1. Remove the 12-field `setTerms` ABI (`evmSecurityRegistryTerms12Abi`), the `terms12` shape probe
   (`evmSecurityTermsShapeFromCode`, `readEvmSecurityTermsShape`) and the EVM `termsShape` plumbing in
   `packages/wallet-connect/src/evm/contracts/securityRegistry.ts` and
   `packages/trustee/src/api/useRiskCouncil.ts` (Stellar keeps its shape probe); then the
   wallet-connect guard's `PENDING_REMOVAL` ends empty.
2. Remove the f92d719 terms/coverage view decoders (`packages/worker/src/indexer/security_registry_views.rs`).
3. Decode and store `YieldBooked` (replacing `interest_minted: "0"` and its shortcut in
   `parse_cash_repaid`), `InterestSettled`, `RecordPaidDown`, `RateLimitApplied` and the setters where
   the Stellar side has the same concept.
4. Guard test, trustee side: `packages/worker/tests/vendored_abi_guard.rs` covers every `sol!` event
   and function the worker binds (the API binds none). It still lists the item-1 legacy decoders and
   `InspectionApproved` in `PENDING_REMOVAL`; that list must end empty. The wallet-connect JSON ABIs
   used by the trustee are not yet checked against the vendored sources.

## Follow-ups

- Indexer run on anvil with the 0bbec7b contracts.
- Dashboard actions for `payDown`, `InterestSettled` and the new setters.
