# #2838: Risk Council actions on Arbitrum One (schedule, execute, readyAt)

Every Risk Council action of the Stellar pages, signed on Arbitrum One by the Risk Council vault
through Fordefi (#2837). Spec: [trustee-flows "Arbitrum One Risk Council inventory (#2838)"](../../frontend/trustee-flows.md#arbitrum-one-risk-council-inventory-2838).

## Inventory

All through the Arbitrum AccessManager (`canCall`, then `execute`, or `schedule` and `execute`
after `readyAt`); signatures from the vendored `pipeline-contracts@0bbec7b` ABIs.

| Page | Action (Stellar fn) | Target | Function | Selector | State before #2838 |
|---|---|---|---|---|---|
| Origination detail | Approve & draw (`draw_loan`) | LoanRegistry | `drawLoan(string,Economics)` | `0x675ebc7d` | immediate `execute` only |
| Loan detail, Matured | Roll over (`rollover`) | LoanRegistry | `rollover(uint256,uint32,uint64)` | `0x0971a074` | immediate `execute` only |
| Escalate | Declare default (`set_default`) | LoanRegistry | `setDefault(uint256)` | `0xe0da6b66` | schedule/execute (#1943) |
| Amend economics | Amend (`amend_economics`) | LoanRegistry | `amendEconomics(uint256,uint32,uint64)` | `0x00b14774` | schedule/execute (#1943) |
| Amend economics | Adjust interest (`adjust_interest`) | LoanRegistry | `adjustInterest(uint256,int256,bytes32)` | `0x6d10dec4` | schedule/execute (#1943) |
| Default resolution | Write down (`write_down`) | LoanRegistry | `writeDown(uint256,uint256)` | `0x5bd45aa1` | schedule/execute (#1943) |
| Default resolution | Close defaulted (`close_defaulted`) | LoanRegistry | `closeDefaulted(uint256,uint8)` | `0x7892936e` | schedule/execute (#1943) |
| Default resolution | Cure (`cure`) | LoanRegistry | `cure(uint256)` | `0xb7e5262a` | schedule/execute (#1943) |
| Security | Set terms (`set_terms`) | SecurityRegistry | `setTerms(uint256,Terms)` | `0x45f225f5` | schedule/execute (#1942) |
| Security | Resolve flag (`resolve_flag`) | SecurityRegistry | `resolveFlag(uint256,uint256,uint8,bytes32)` | `0xa74e813c` | schedule/execute (#1942) |
| Security | Release with consent (`release_with_consent`) | SecurityRegistry | `releaseWithConsent(uint256,bytes32)` | `0x115f901f` | schedule/execute (#1942) |
| Inspector panel | Set inspectors (`set_inspectors`) | RecordNft | `setInspectors(address[])` | `0xa84489a4` | schedule/execute (#1942) |
| Repayment recovery | Reverse repayment (`reverse_repay`) | Minter | `reverseRepay(uint256,uint256,bytes32)` | `0x0cff7536` | schedule/execute (#1943) |
| Origination detail | Register debt token (`register_deal`) | DealTokenFactory | `registerDeal(uint256)` | `0x19da0d36` | schedule/execute (#1892) |

## Done

- Draw and rollover: `drawEvmLoan` / `rolloverEvmLoan` take `mode`; `useCouncilLoan` reads
  `canCall` and the schedule on the Arbitrum AccessManager instead of forcing `execute-now`.
- #2805 core: `useScheduledOperation(canCall, schedule)` holds the clock and expiry once; the
  per-loan Risk Council pages and draw/rollover use it, so draw and rollover no longer offer Execute
  after `readyAt + 604800`.
- Tests with a mocked EVM provider for every row (selector, `canCall` gate, schedule then execute,
  no-role and wrong-chain refusal). The Fordefi stand-in run is #2876 (owner decision 2026-12-17).

## Left for #2805

- The "expired, schedule again" line on the draw and rollover surfaces (they fall back to the plain
  schedule state), and the complexity targets of that issue.
