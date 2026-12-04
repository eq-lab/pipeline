# Deposit Routing

## Overview

Owner decision 2026-12-04 (#2466). LP USDC lands on a **temporary (intake) wallet**: on EVM the DepositManager's `custodian`, on Stellar the USDC custody account. Both are Fordefi vaults (`CHAIN_<id>_FORDEFI_VAULT_ID`, [custody client](../references/backend.md#custody-transfers-fordefi)). After screening, the relayer step "deposit routing" (`packages/worker/src/relayer/deposit_routing.rs`, after the AML/KYT step of every tick, EVM and Stellar) moves exactly the deposit amount out of it:

- `kyt_status = 1` (clear) → **wallet 1** (`CHAIN_<id>_DEPOSIT_ROUTING_CLEAN_WALLET`), destination kind `clean`.
- `kyt_status = 2` (AML **or** KYT flagged, per #2459) → **wallet 2** (`CHAIN_<id>_DEPOSIT_ROUTING_FLAGGED_WALLET`), destination kind `flagged`.
- `kyt_status` NULL (unscreened or `Unavailable`) or `3` (manual review): not routed; the funds stay on the temporary wallet and screening retries as before.

What happens to funds on wallet 2 afterwards (refund, release after a false positive) is manual and off-chain. There is no reverse move: a later re-screen that flags the LP does not move funds already on wallet 1.

## Backing

**Only wallet 1 is backing**; the temporary wallet and wallet 2 are not. Set the backend custody address lists (`JOB_INDEXER_STELLAR_CUSTODY_ADDRESSES`, `JOB_INDEXER_EVM_<id>_CUSTODY_ADDRESSES`, `CHAIN_<id>_*_API_*_CUSTODY_ADDRESSES`) to wallet 1 only: a transfer temporary → wallet 1/2 has an untracked side, so it is an internal movement, not an inflow.

## Routing record

One `deposit_routings` row per deposit (`log_id` unique → `contract_logs.id`): chain, request id, verdict, destination kind and address, amount, `idempotence_id` (the `x-idempotence-id`, from the key `deposit:<chain>:<request_id>:<log_id>`, which is also the Fordefi note), custody `transfer_id`, `status`, `tx_hash`, `last_error`, `attempts`, timestamps. Each tick:

1. **Queue.** Every `DepositRequested` with `kyt_status` 1 or 2, `kyt_screened_at` at or after the chain's cut-over and no row gets a `new` row (`ON CONFLICT DO NOTHING`).
2. **Send.** A `new` row due for an attempt is claimed by a conditional `new → sending` update, so only one worker sends it, then sent from the chain's vault through the custody client. Outcome: a transfer id → `pending`; `Rejected` (policy refusal, insufficient balance, bad input) → `failed`, ERROR `deposit routing failed`, no auto-retry; `Unavailable` (nothing was created) → back to `new`, next attempt after 1, 2, 4 … minutes (at most 1 hour); `Ambiguous` (the create may exist) → `unknown`, ERROR `deposit routing outcome unknown, not re-sent`. A row left in `sending` for 15 minutes (the worker died mid-send) also becomes `unknown` with that alert. `unknown` is not re-sent automatically until Fordefi's repeat behaviour for the same `x-idempotence-id` is confirmed (#2465); reconcile it by the note in the Fordefi console.
3. **Track.** `pending` rows are polled: `Completed` → `completed` with `tx_hash`; `Failed` → `failed` with the ERROR alert; still pending 30 minutes after the send → ERROR `deposit routing transfer stuck in pending` on every tick.

## Config

Per chain, off by default: `CHAIN_<id>_DEPOSIT_ROUTING_ENABLED`, `CHAIN_<id>_DEPOSIT_ROUTING_ASSET` (EVM: the USDC ERC-20 address; Stellar: `USDC:<issuer G…>`), `CHAIN_<id>_DEPOSIT_ROUTING_CLEAN_WALLET`, `CHAIN_<id>_DEPOSIT_ROUTING_FLAGGED_WALLET` (`0x…` / `G…`, different). Enabling needs the chain's Fordefi vault and AML/KYT screening on, or relayer startup fails. Wallets 1 and 2 and the temporary vaults are created in Fordefi by a person; test deployments are repointed to the temporary vaults (`setCustodian` on the DepositManager, Stellar custody config).

**Cut-over.** The relayer stores the time it first starts with routing enabled in `deposit_routing_cutovers`; deposits screened before it are not routed automatically (manual). Starting with routing disabled deletes the cut-over, so vouchers of deposits without a routing row go back to the pre-routing behaviour; a deposit that already has a routing row keeps the voucher gate below until that row is `completed`.

## Voucher gate

`GET /v1/deposits/{request_id}/voucher` (EVM and Stellar) and the request feed read a clear deposit that has a routing row, or (without one) was screened at or after the cut-over, as unscreened (`kyt_status` NULL: 425 `reason: "kyt_pending"`, feed `PendingVerification`) until its routing row is `completed`; `failed` / `unknown` keep it withheld (the worker alerts). Deposits screened before the cut-over and flagged deposits answer as before. Withdrawal vouchers and claims are unchanged. So PLUSD is never minted against USDC outside wallet 1.
