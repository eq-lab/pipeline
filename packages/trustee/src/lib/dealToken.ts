// spec: docs/frontend/trustee-flows.md#register-debt-token-1766
import { loanActionChainReason } from "./targetChains";

export const DEBT_TOKEN_NOT_CONFIGURED =
  "Debt token registration isn't configured for this environment.";

export interface DealReadState {
  data: { debt: string } | null | undefined;
  isPending: boolean;
  isError: boolean;
}

export type DebtTokenView =
  | { kind: "hidden" }
  | { kind: "blocked"; reason: string }
  | { kind: "unregistered" }
  | { kind: "registered"; debt: string };

export function debtTokenView(
  chainId: number | null | undefined,
  configured: boolean,
  deal: DealReadState,
): DebtTokenView {
  const chainReason = loanActionChainReason(chainId);
  if (chainReason) return { kind: "blocked", reason: chainReason };
  if (!configured) {
    return { kind: "blocked", reason: DEBT_TOKEN_NOT_CONFIGURED };
  }
  if (deal.isError || deal.isPending || deal.data === undefined) {
    return { kind: "hidden" };
  }
  return deal.data === null
    ? { kind: "unregistered" }
    : { kind: "registered", debt: deal.data.debt };
}

export function debtTokenRegistered(deal: DealReadState): {
  registered: boolean | null;
  debt: string | null;
} {
  if (deal.isError || deal.data === undefined) {
    return { registered: null, debt: null };
  }
  return deal.data === null
    ? { registered: false, debt: null }
    : { registered: true, debt: deal.data.debt };
}
