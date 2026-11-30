---
title: Smart contracts overview
order: 21
section: Technical overview
---

# Smart contracts overview

Every Protocol Layer contract: purpose, key rules, role gates.

## Contract reference

| Contract | Purpose | Key rules |
|---|---|---|
| **PLUSD** | Dollar token. 1 PLUSD = 1 USD of claim on the pool | Only addresses approved by the issuer after KYT can hold it. Minted only by the deposit manager and the minter. |
| **sPLUSD** | Staking vault share over PLUSD | Share price rises as loan interest is released into the vault over 30 days. It falls when the pool's share of a defaulted facility moves to its pocket, or when a loss is absorbed. Keeps per-holder balance history for default snapshots. |
| **Loan registry** | One record per facility | Terms fixed at approval: facility size, each lender's share (the lending vehicle's and the Originator's), offtaker price, rate, dates. Records status, drawdowns, repayments, write-downs, interest periods and each repayment's split by lender. Simple interest on outstanding principal. Fees capped at 50 % of interest plus fees. |
| **Security registry** | Collateral for each facility | One record per security instrument, written and attested by the Security Agent. Records hold no value. Inspections are entered by one operator and approved by another; the contract computes variances. Computes LTV and opens margin calls. No haircut. |
| **Debt token factory** | One debt token per loan | 1 debt token = 1 USD of principal outstanding. Held by the capital account. Kept in line with the loan registry. Never money. |
| **Deposit manager** | USDC deposit | USDC goes straight to the deposit custody account. PLUSD is minted 1:1 to the lender after the backend signs a single-use voucher. Minimum 1,000 USDC; 5,000,000 per deposit; 10,000,000 per 24 hours. |
| **Withdrawal queue** | Exit from the liquidity buffer | The lender escrows PLUSD. A claim needs a backend voucher and enough USDC in the withdrawal custody account, which holds the buffer, to cover the queue up to that request. Retail claims pay at once while the buffer covers the queue; larger withdrawals pay at the quarterly windows. Pays USDC from that account through its allowance and burns the PLUSD. Can carry one recovery rate below 1, set once. |
| **Minter** | Cash book and PLUSD mints for bank wires, interest, fees and bank income | Books bank wires in (mints PLUSD 1:1 and stakes it for the lender), drawdowns, interest (the pool's interest, net of fees, released into the vault over the next 30 days; Pipeline's fee staked for the capital wallet as sPLUSD shares after 14 days), repayments, wire-outs, USDC-to-bank ramps, bank income and charges, and their reversals. Each bank reference is single-use. Limits on PLUSD minted for wires in, interest, fees and bank income: 1,000,000 per transaction and 10,000,000 per 24 hours. |
| **Pocket** | Defaulted facilities | Holds the pool's share of a defaulted facility in PLUSD for the sPLUSD holders at the moment of default. Releases recoveries for them to claim. Burns write-downs. |
| **Access manager** | Role hub | Maps every privileged action to one role. Grants roles with an execution delay. Schedules and executes delayed calls. A role's guardian can cancel its scheduled calls. |

## Privileged role catalogue

| Role | Holder | Capability |
|---|---|---|
| **Minter role** | Deposit manager and minter contracts | Mint PLUSD. Contract-held; no human key. |
| **Whitelist Admin** | Backend key and Admin | Approve addresses to hold PLUSD. |
| **Trustee** | The Independent Trustee | Service facilities: drawdown, status between Performing and WatchList, closing. Register debt tokens. Book drawdowns, wire-outs, ramps and expenses. |
| **Cash Reporter** | 2-of-2 multisig | Book bank wires in, interest, loan repayments and bank income. Runs with no delay. |
| **Risk Council** | Risk Council Multisig, three voting members | Approve facilities and add them to the loan registry. Approve rollovers. Declare default, write down, cure, close defaulted facilities, amend rate and maturity, adjust interest, reverse drawdowns and repayments, correct the cash book. Resolve inspection flags and set a manual price. A default runs at once. Other actions, approval and the reversal of a repayment included, run after a 24-hour delay. |
| **Pauser** | Multisig | Pause each pausable contract. |
| **Upgrader** | Multisig | Upgrade contracts. |
| **Guardian** | Multisig | Cancel scheduled calls of the roles above. |
| **Admin** | Multisig | Every action not mapped to another role: grant and revoke roles, unpause, set custody accounts, voucher key, limits, the fee recipient (the capital wallet) and recovery rate. No delay. |
| **Security Agent** | The Security Agent | Write and attest security records, handovers and releases. |
| **Inspection Operator** | The lending vehicle, two-person entry | Enter and approve Pipeline's inspection results. |
