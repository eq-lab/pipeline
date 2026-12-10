// spec: docs/product-specs/trustee-actions-security.md
import type {
  FlagOutcome,
  RelayMode,
  RiskCouncilCall,
  RiskCouncilClosureReason,
  SecurityPaymentTerm,
  SecurityRegistryCall,
} from "@pipeline/wallet-connect";
import type { SubmitTrusteeActionInput } from "@/api/useTrusteeActions";

type Params = Record<string, unknown>;

export function councilCallOf(
  type: string,
  p: Params,
): RiskCouncilCall | SecurityRegistryCall | null {
  const loanId = p.loan_id as number;
  switch (type) {
    case "set_default":
    case "cure":
      return { fn: type, loanId };
    case "amend_economics":
      return {
        fn: type,
        loanId,
        rateBps: p.rate_bps as number,
        maturity: p.maturity as number,
      };
    case "adjust_interest":
      return {
        fn: type,
        loanId,
        delta: p.delta as string,
        reasonHash: p.reason_hash as string,
      };
    case "write_down":
      return { fn: type, loanId, amount: p.amount as string };
    case "close_defaulted":
      return {
        fn: type,
        loanId,
        reason: p.reason as RiskCouncilClosureReason,
      };
    case "set_terms": {
      const t = p.terms as Params;
      return {
        fn: type,
        loanId,
        terms: {
          advanceRatioBps: t.advance_ratio_bps as number,
          marginCallRatioBps: t.margin_call_ratio_bps as number,
          curePeriod: t.cure_period as number,
          priceStaleAfter: t.price_stale_after as number,
          paymentTerm: t.payment_term as SecurityPaymentTerm,
          gracePeriod: t.grace_period as number,
          defaultRate: t.default_rate as number,
          attestationInterval: t.attestation_interval as number,
          inspectionInterval: t.inspection_interval as number,
          toleranceBps: t.tolerance_bps as number,
          gradeToleranceBps: t.grade_tolerance_bps as number,
          ...("default_ratio_bps" in t
            ? {
                defaultRatioBps: t.default_ratio_bps as number,
                originatorFeeRate: t.originator_fee_rate as number,
              }
            : {}),
        },
      };
    }
    case "resolve_flag":
      return {
        fn: type,
        recordId: p.record_id as number,
        inspectionId: p.inspection_id as number | undefined,
        outcome: p.outcome as FlagOutcome,
        reasonHash: p.reason_hash as string,
      };
    case "release_with_consent":
      return {
        fn: type,
        recordId: p.record_id as number,
        consentHash: p.consent_hash as string,
      };
    case "set_inspectors":
      return { fn: type, inspectors: p.inspectors as string[] };
    default:
      return null;
  }
}

export function securityActionOf(
  call: SecurityRegistryCall,
  mode: RelayMode,
): Pick<SubmitTrusteeActionInput, "type" | "params"> {
  switch (call.fn) {
    case "set_terms": {
      const t = call.terms;
      return {
        type: call.fn,
        params: {
          mode,
          loan_id: call.loanId,
          terms: {
            advance_ratio_bps: t.advanceRatioBps,
            margin_call_ratio_bps: t.marginCallRatioBps,
            cure_period: Number(t.curePeriod),
            price_stale_after: Number(t.priceStaleAfter),
            payment_term: t.paymentTerm,
            grace_period: Number(t.gracePeriod),
            default_rate: t.defaultRate,
            attestation_interval: Number(t.attestationInterval),
            inspection_interval: Number(t.inspectionInterval),
            tolerance_bps: t.toleranceBps,
            grade_tolerance_bps: t.gradeToleranceBps,
            ...(t.defaultRatioBps !== undefined
              ? {
                  default_ratio_bps: t.defaultRatioBps,
                  originator_fee_rate: t.originatorFeeRate,
                }
              : {}),
          },
        },
      };
    }
    case "resolve_flag":
      return {
        type: call.fn,
        params: {
          mode,
          record_id: call.recordId,
          inspection_id: call.inspectionId,
          outcome: call.outcome,
          reason_hash: call.reasonHash,
        },
      };
    case "release_with_consent":
      return {
        type: call.fn,
        params: {
          mode,
          record_id: call.recordId,
          consent_hash: call.consentHash,
        },
      };
    case "set_inspectors":
      return { type: call.fn, params: { mode, inspectors: call.inspectors } };
    default:
      throw new Error(`${call.fn} is not a Risk Council action`);
  }
}
