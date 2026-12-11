// spec: docs/frontend/trustee-flows.md#security-marks-1859
import { useState, type ReactNode } from "react";
import { Button, InlineError } from "@pipeline/ui";
import { securityReasonHash } from "@pipeline/wallet-connect";
import {
  securityMarksConfigured,
  useCheckCoverage,
  useRecordExtensionConsent,
} from "@/api/useSecurityMarks";
import { CardTitle } from "@/components/detail/DetailCard";
import { KeyValueRow } from "@/components/detail/KeyValueRow";
import {
  CARD_CLASS,
  INK,
  INK_MUTED,
  cardStyle,
} from "@/components/detail/detailTokens";
import {
  CONSENT_HELP,
  consentFormError,
  newMaturitySeconds,
  securityMarksErrorCopy,
} from "@/lib/securityMarks";
import { stellarOnlyActionReason } from "@/lib/targetChains";
import { todayUtcDateInput } from "@/lib/wireOut";
import { useTextHash } from "./-risk-council-shared";
import { SecurityAgentCard } from "./-SecurityAgentCard";
import { HINT_CLASS, INPUT_CLASS, shortHash } from "./-WireOutsSection";
import {
  NO_CONSENTS_TEXT,
  type ExtensionConsentRow,
  type SecurityActionsView,
} from "./-securityActions";

const NOTE_CLASS =
  "font-[family-name:var(--font-body)] text-[13px] leading-[18.2px]";
const SUBTITLE_CLASS =
  "font-[family-name:var(--font-body)] text-[15px] leading-[21px]";

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className="flex flex-col gap-2 text-sm">
      {label}
      {children}
    </label>
  );
}

function ConsentList({ rows }: { rows: ExtensionConsentRow[] }) {
  if (rows.length === 0) {
    return (
      <p
        data-testid="loan-detail-extension-consents-empty"
        className={NOTE_CLASS}
        style={{ color: INK_MUTED }}
      >
        {NO_CONSENTS_TEXT}
      </p>
    );
  }
  return (
    <div data-testid="loan-detail-extension-consents">
      {rows.map((row, i) => (
        <KeyValueRow
          key={row.key}
          label={`Consent ${row.position}`}
          isLast={i === rows.length - 1}
        >
          <span
            data-testid="loan-detail-extension-consent"
            className="flex flex-wrap justify-end gap-x-[12px]"
          >
            <span>Extend to {row.newMaturity}</span>
            <span title={row.consentHash} className="font-mono text-[13px]">
              {row.consentHash === "—"
                ? row.consentHash
                : shortHash(row.consentHash)}
            </span>
            <span style={{ color: INK_MUTED }}>Recorded {row.recordedAt}</span>
          </span>
        </KeyValueRow>
      ))}
    </div>
  );
}

function CheckCoverage({
  chainId,
  loanId,
}: {
  chainId: number | null | undefined;
  loanId: number;
}) {
  const check = useCheckCoverage();
  const error = check.error
    ? securityMarksErrorCopy(
        check.error,
        "Could not check coverage. Please try again.",
      )
    : null;
  return (
    <div className="flex flex-col gap-[12px]">
      <Button
        type="button"
        variant="primary-blue"
        size="m"
        data-testid="check-coverage-button"
        disabled={check.isPending}
        onClick={() =>
          void check.mutateAsync({ chainId, loanId }).catch(() => {})
        }
      >
        Check coverage
      </Button>
      {check.isSuccess && (
        <p
          data-testid="check-coverage-result"
          className={NOTE_CLASS}
          style={{ color: INK }}
        >
          Coverage check sent for approval. The card updates once it is on chain
          and indexed.
        </p>
      )}
      {error && (
        <div role="alert" data-testid="check-coverage-error">
          <InlineError message={error.message} details={error.details} />
        </div>
      )}
    </div>
  );
}

function ConsentForm({
  chainId,
  loanId,
}: {
  chainId: number | null | undefined;
  loanId: number;
}) {
  const consent = useRecordExtensionConsent();
  const today = todayUtcDateInput();
  const [dateInput, setDateInput] = useState("");
  const [reference, setReference] = useState("");
  const [sent, setSent] = useState(false);
  const consentHash = useTextHash(reference, securityReasonHash);
  const formError = consentFormError({ dateInput, reference }, today);
  const pending = consent.isPending;
  const error = consent.error
    ? securityMarksErrorCopy(
        consent.error,
        "Could not record this consent. Please try again.",
      )
    : null;

  async function submit() {
    if (formError !== null || consentHash === null || pending) return;
    setSent(false);
    try {
      await consent.mutateAsync({
        chainId,
        loanId,
        newMaturity: newMaturitySeconds(dateInput),
        consentHash,
      });
      setSent(true);
      setDateInput("");
      setReference("");
    } catch {
      return;
    }
  }

  return (
    <div className="flex flex-col gap-[12px]">
      <span className={SUBTITLE_CLASS} style={{ color: INK_MUTED }}>
        Record buyer consent
      </span>
      <p className={NOTE_CLASS} style={{ color: INK_MUTED }}>
        {CONSENT_HELP}
      </p>
      <Field label="New maturity (UTC)">
        <input
          type="date"
          data-testid="extension-consent-date"
          className={INPUT_CLASS}
          value={dateInput}
          min={today}
          disabled={pending}
          onChange={(event) => setDateInput(event.target.value)}
        />
      </Field>
      <Field label="Buyer consent reference">
        <input
          type="text"
          data-testid="extension-consent-reference"
          className={INPUT_CLASS}
          value={reference}
          disabled={pending}
          onChange={(event) => setReference(event.target.value)}
        />
      </Field>
      {formError && (dateInput !== "" || reference !== "") && (
        <p
          role="alert"
          data-testid="extension-consent-validation"
          className={HINT_CLASS}
        >
          {formError}
        </p>
      )}
      {consentHash && (
        <KeyValueRow label="Consent hash" isLast>
          <span
            data-testid="extension-consent-hash"
            className="font-mono text-[13px] leading-[18px] break-all"
          >
            {consentHash}
          </span>
        </KeyValueRow>
      )}
      {sent && (
        <p
          data-testid="extension-consent-result"
          className={NOTE_CLASS}
          style={{ color: INK }}
        >
          Consent sent for approval. The list updates once it is on chain and
          indexed.
        </p>
      )}
      {error && (
        <div role="alert" data-testid="extension-consent-error">
          <InlineError message={error.message} details={error.details} />
        </div>
      )}
      <Button
        type="button"
        variant="primary-blue"
        size="m"
        data-testid="extension-consent-submit"
        disabled={formError !== null || consentHash === null || pending}
        onClick={() => void submit()}
      >
        Record consent
      </Button>
    </div>
  );
}

export function SecurityActionsCard({
  view,
  chainId,
  loanId,
}: {
  view: SecurityActionsView;
  chainId: number | null | undefined;
  loanId: number | null;
}) {
  const stellar = stellarOnlyActionReason(chainId) === null;
  if (!stellar || loanId === null || !securityMarksConfigured()) return null;
  const agent = <SecurityAgentCard chainId={chainId} loanId={loanId} />;
  if (view.state === "hidden") return agent;
  return (
    <>
      {actions(view, chainId, loanId)}
      {agent}
    </>
  );
}

function actions(
  view: SecurityActionsView,
  chainId: number | null | undefined,
  loanId: number,
) {
  return (
    <div
      className={`${CARD_CLASS} gap-[16px] p-[26px]`}
      style={cardStyle()}
      data-testid="loan-detail-security-actions"
    >
      <CardTitle>Security actions</CardTitle>
      {view.notes.map((note) => (
        <p
          key={note}
          data-testid="loan-detail-security-actions-note"
          className={NOTE_CLASS}
          style={{ color: INK_MUTED }}
        >
          {note}
        </p>
      ))}
      <CheckCoverage chainId={chainId} loanId={loanId} />
      <span className={SUBTITLE_CLASS} style={{ color: INK_MUTED }}>
        Extension consents
      </span>
      <ConsentList rows={view.consents} />
      <ConsentForm chainId={chainId} loanId={loanId} />
    </div>
  );
}
