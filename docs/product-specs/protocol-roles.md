# Protocol roles

> Target role holders agreed on 30 Nov – 1 Dec 2026. Contract changes are tracked in the "Roles alignment" epics of `eq-lab/pipeline-stellar-contracts` and `eq-lab/pipeline-contracts`.

## Holders

| Role | Holder | Does | Never does |
|---|---|---|---|
| Admin | Multisig | Grant and revoke roles; settings (custodians, treasury, limits, voucher key); unpause; upgrade | Credit decisions; bookings |
| Guardian | Multisig | Pause; cancel scheduled actions of operational roles | Run any action |
| Risk Council | Multisig, 2 of 3 | Create loans; rollover; amend economics; WatchList; default (no delay); cure; write-down; close defaulted loans; security terms; resolve flags; release with consent; reversals and corrections; redemption rate | Move cash; mint |
| Operator | Multisig | Drawdowns, repayments, income, wires in and out, ramps, expenses; close repaid loans; freeze holders; security records; inspections | Create a loan; default; write-down |
| Independent Trustee | Trust company | Co-signs custody and vehicle payments, off-chain | Any on-chain action |
| Backend relayer key | Backend | Whitelist wallets after KYT | Anything else |
| Backend voucher key | Backend | Sign deposit and withdrawal vouchers | Anything else |
| Backend price key | Backend | Write collateral prices | Anything else |

## Code roles

| Stellar | EVM | Holder |
|---|---|---|
| ADMIN, UPGRADER | ADMIN | Admin multisig |
| GUARDIAN, PAUSER | guardian of every operational role; PAUSER (new) | Guardian multisig |
| RISK_COUNCIL (24 h), RISK_COUNCIL_FAST (new, 0) | LRM_COUNCIL (new), LRM_COUNCIL_FAST (new, 0), MINTER_COUNCIL (new), SEC_COUNCIL | Risk Council multisig |
| OPERATOR (renamed from TRUSTEE), CASH_REPORTER, SECURITY_AGENT, INSPECTION_OPERATOR, WHITELIST_ADMIN | LRM, MINTER_OPS, MINT_CALLER, SEC_AGENT, SEC_OPERATOR, WLM | Operator multisig |
| WHITELIST_ADMIN | WLM | Backend relayer key |
| PRICE_FEEDER (new) | SEC_VALUER | Backend price key |

## Rules

- An inspection counts as soon as the Operator enters it. No second approval.
- `set_default` / `setDefault` runs with no delay.
- The Independent Trustee holds no contract role. Nothing leaves the Capital Wallet without its signature; it co-signs the withdrawal custody account's top-ups and the queue's allowance.
- The first drawdown of a loan registers its DEBT token in the same transaction.
- Margin calls open automatically at the advance ratio plus 5 points; 3 business days to cure.
- The buyer's extension consent is not recorded on-chain.
