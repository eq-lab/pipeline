// spec: docs/frontend/trustee-flows.md#transactions
import type { ReactNode } from "react";
import type { LoanSecurityTerms } from "@/api/useLoanSecurity";
import type { TrusteeTransactionItem } from "@/api/useTrusteeTransactions";
import { formatTermsRows } from "./-risk-council-terms";

const EVM_PAYMENT_TERMS = ["Lc", "Dp", "Da", "OpenAccount"];
const SET_TERMS = /(?:\bnewTerms \([^)]*\)|\bterms \{[^}]*\})/;
// The API joins args with ", ", so a URL arg is often followed by a comma:
// the match must not end on punctuation, or the href gets it too.
const URL_RE = /(https?:\/\/\S*[^\s,.;:!?)\]}'"])/;

type Args = Record<string, unknown>;

function termsOf(args: Args): LoanSecurityTerms | null {
  const stellar = args.terms as Record<string, unknown> | undefined;
  const evm = args.newTerms as Record<string, string> | undefined;
  if (stellar && typeof stellar === "object") {
    const pt = stellar.payment_term;
    return {
      ...stellar,
      payment_term: Array.isArray(pt) ? String(pt[0]) : undefined,
    } as LoanSecurityTerms;
  }
  if (evm && typeof evm === "object") {
    const n = (k: string) => Number(evm[k]);
    return {
      advance_ratio_bps: n("advanceRatioBps"),
      margin_call_ratio_bps: n("marginCallRatioBps"),
      default_ratio_bps: n("defaultRatioBps"),
      cure_period: evm.curePeriod,
      price_stale_after: evm.priceStaleAfter,
      payment_term: EVM_PAYMENT_TERMS[n("paymentTerm")],
      grace_period: evm.gracePeriod,
      default_rate: n("defaultRate"),
      originator_fee_rate: n("originatorFeeRate"),
      attestation_interval: evm.attestationInterval,
      inspection_interval: evm.inspectionInterval,
      tolerance_bps: n("toleranceBps"),
      grade_tolerance_bps: n("gradeToleranceBps"),
    };
  }
  return null;
}

// Stellar names the call `set_terms`; the EVM decoder keeps the ABI name `setTerms`.
const isSetTerms = (fn: string | undefined) =>
  fn === "set_terms" || fn === "setTerms";

export function readableDescription(tx: TrusteeTransactionItem): string {
  const call = isSetTerms(tx.function) ? tx : tx.target;
  const terms = call && isSetTerms(call.function) ? termsOf(call.args) : null;
  if (!terms) return tx.description;
  const rows = formatTermsRows(terms).map(({ label, value }) =>
    /interval$/.test(label) && value === "0 s"
      ? `${label} off`
      : `${label} ${value}`,
  );
  return tx.description.replace(SET_TERMS, `terms: ${rows.join(", ")}`);
}

const shorten = (url: string) =>
  url.length > 48 ? `${url.slice(0, 32)}…${url.slice(-12)}` : url;

export function TxDescription({
  tx,
}: {
  tx: TrusteeTransactionItem;
}): ReactNode {
  return (
    <div className="break-words [overflow-wrap:anywhere]">
      {readableDescription(tx)
        .split(URL_RE)
        .map((part, i) =>
          i % 2 ? (
            <a
              key={i}
              href={part}
              title={part}
              target="_blank"
              rel="noreferrer"
              className="underline"
              onClick={(e) => e.stopPropagation()}
            >
              {shorten(part)}
            </a>
          ) : (
            part
          ),
        )}
    </div>
  );
}
