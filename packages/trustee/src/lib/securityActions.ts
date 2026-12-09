// spec: docs/product-specs/trustee-actions-security.md
import type { RelayMode, SecurityRegistryCall } from "@pipeline/wallet-connect";
import type { SubmitTrusteeActionInput } from "@/api/useTrusteeActions";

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
            default_ratio_bps: t.defaultRatioBps,
            cure_period: Number(t.curePeriod),
            price_stale_after: Number(t.priceStaleAfter),
            payment_term: t.paymentTerm,
            grace_period: Number(t.gracePeriod),
            default_rate: t.defaultRate,
            originator_fee_rate: t.originatorFeeRate,
            attestation_interval: Number(t.attestationInterval),
            inspection_interval: Number(t.inspectionInterval),
            tolerance_bps: t.toleranceBps,
            grade_tolerance_bps: t.gradeToleranceBps,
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
