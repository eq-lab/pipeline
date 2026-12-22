// spec: docs/frontend/trustee-flows.md#security-agent-actions
import { useState, type ReactNode } from "react";
import { Button, InlineError } from "@pipeline/ui";
import {
  SECURITY_CONTROL_KINDS,
  SECURITY_DOC_KINDS,
  SECURITY_PERFECTIONS,
  SECURITY_PROTECTIONS,
  SECURITY_UNITS,
  sha256FileHex,
  type SecurityAgentFn,
} from "@pipeline/wallet-connect";
import { useChainWallet } from "@/lib/chainWallet";
import { chainAmountDecimals, isStellarTarget } from "@/lib/targetChains";
import { useSecurityAgent } from "@/api/useSecurityAgent";
import { useSecurityRegistryAccess } from "@/api/useSecurityMarks";
import {
  ConnectWalletLink,
  RefreshWalletButton,
} from "@/components/ConnectWalletLink";
import { INK_MUTED } from "@/components/detail/detailTokens";
import { Select as SharedSelect } from "@/components/Select";
import { scheduledCopy, stageLabel } from "@/lib/accessManagerAction";
import {
  EMPTY_AGENT_FORM,
  RELEASE_HELP,
  SECURITY_AGENT_ACTIONS,
  SECURITY_AGENT_NO_ROLE,
  agentFormError,
  buildAgentCall,
  securityAgentErrorCopy,
  type SecurityAgentForm,
} from "@/lib/securityAgent";
import { accessState } from "@/lib/securityMarks";
import { INPUT_CLASS } from "./-WireOutsSection";

const NOTE_CLASS =
  "font-[family-name:var(--font-body)] text-[13px] leading-[18.2px]";

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className="flex flex-col gap-2 text-sm">
      {label}
      {children}
    </label>
  );
}

function Text({
  label,
  value,
  onChange,
  disabled,
  testId,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  disabled: boolean;
  testId: string;
}) {
  return (
    <Field label={label}>
      <input
        type="text"
        data-testid={testId}
        className={INPUT_CLASS}
        value={value}
        disabled={disabled}
        onChange={(e) => onChange(e.target.value)}
      />
    </Field>
  );
}

function Select({
  label,
  value,
  options,
  onChange,
  disabled,
  testId,
}: {
  label: string;
  value: string;
  options: readonly string[];
  onChange: (value: string) => void;
  disabled: boolean;
  testId: string;
}) {
  return (
    <Field label={label}>
      <SharedSelect
        data-testid={testId}
        value={value}
        disabled={disabled}
        onChange={(e) => onChange(e.target.value)}
      >
        {options.map((o) => (
          <option key={o} value={o}>
            {o}
          </option>
        ))}
      </SharedSelect>
    </Field>
  );
}

function HashField({
  label,
  value,
  onChange,
  disabled,
  testId,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  disabled: boolean;
  testId: string;
}) {
  return (
    <div className="flex flex-col gap-2">
      <Text
        label={label}
        value={value}
        onChange={onChange}
        disabled={disabled}
        testId={testId}
      />
      <input
        type="file"
        data-testid={`${testId}-file`}
        disabled={disabled}
        onChange={(e) => {
          const file = e.target.files?.[0];
          if (file) void sha256FileHex(file).then(onChange);
        }}
      />
    </div>
  );
}

function RecordFields({
  form,
  set,
  disabled,
}: {
  form: SecurityAgentForm;
  set: (patch: Partial<SecurityAgentForm["record"]>) => void;
  disabled: boolean;
}) {
  const r = form.record;
  return (
    <>
      <Select
        label="Protection"
        value={r.protection}
        options={SECURITY_PROTECTIONS}
        disabled={disabled}
        testId="agent-protection"
        onChange={(v) => set({ protection: v as typeof r.protection })}
      />
      <Text
        label="Commodity"
        value={r.commodity}
        disabled={disabled}
        testId="agent-commodity"
        onChange={(v) => set({ commodity: v })}
      />
      <Select
        label="Unit"
        value={r.unit}
        options={SECURITY_UNITS}
        disabled={disabled}
        testId="agent-unit"
        onChange={(v) => set({ unit: v as typeof r.unit })}
      />
      <Text
        label="Reference quantity"
        value={r.quantity}
        disabled={disabled}
        testId="agent-quantity"
        onChange={(v) => set({ quantity: v })}
      />
      <Text
        label="Reference grade"
        value={r.referenceGrade}
        disabled={disabled}
        testId="agent-grade"
        onChange={(v) => set({ referenceGrade: v })}
      />
      <Text
        label="Region"
        value={r.region}
        disabled={disabled}
        testId="agent-region"
        onChange={(v) => set({ region: v })}
      />
      <Select
        label="Control"
        value={r.controlKind}
        options={SECURITY_CONTROL_KINDS}
        disabled={disabled}
        testId="agent-control-kind"
        onChange={(v) => set({ controlKind: v as typeof r.controlKind })}
      />
      <Text
        label="Control reference"
        value={r.controlReference}
        disabled={disabled}
        testId="agent-control-reference"
        onChange={(v) => set({ controlReference: v })}
      />
      <Select
        label="Perfection"
        value={r.perfection}
        options={SECURITY_PERFECTIONS}
        disabled={disabled}
        testId="agent-perfection"
        onChange={(v) => set({ perfection: v as typeof r.perfection })}
      />
      <HashField
        label="Site hash (sha256)"
        value={r.siteHash}
        disabled={disabled}
        testId="agent-site-hash"
        onChange={(v) => set({ siteHash: v })}
      />
      <HashField
        label="Release condition (sha256)"
        value={r.releaseCondition}
        disabled={disabled}
        testId="agent-release-condition"
        onChange={(v) => set({ releaseCondition: v })}
      />
      <Select
        label="Document kind"
        value={r.docKind}
        options={SECURITY_DOC_KINDS}
        disabled={disabled}
        testId="agent-register-doc-kind"
        onChange={(v) => set({ docKind: v })}
      />
      <HashField
        label="Document (sha256)"
        value={r.docHash}
        disabled={disabled}
        testId="agent-register-doc-hash"
        onChange={(v) => set({ docHash: v })}
      />
    </>
  );
}

const HASH_LABELS: Partial<Record<SecurityAgentFn, string>> = {
  perfect: "Perfection evidence (sha256)",
  handover: "Hand-over evidence (sha256)",
  add_doc: "Document (sha256)",
  release: "Release reason (sha256)",
  report_mandate_breach: "Breach evidence (sha256)",
  mark_enforced: "Proceeds evidence (sha256)",
};

export function SecurityAgentSection({
  chainId,
  loanId,
}: {
  chainId: number | null | undefined;
  loanId: number;
}) {
  const { address, isConnected, kind } = useChainWallet(chainId);
  const [fn, setFn] = useState<SecurityAgentFn>("register");
  const [form, setForm] = useState<SecurityAgentForm>(EMPTY_AGENT_FORM);
  const [done, setDone] = useState<string | null>(null);
  const access = useSecurityRegistryAccess(fn, true, chainId);
  const agent = useSecurityAgent();
  const connected = isConnected && !!address;
  const state = accessState(access.data, !isStellarTarget(chainId));
  const blocked = !connected || state === "no-role";
  const formError = agentFormError(fn, form, chainAmountDecimals(chainId));
  const pending = agent.isPending;
  const error = agent.error
    ? securityAgentErrorCopy(
        agent.error,
        "Could not send this action. Please try again.",
      )
    : null;
  const patch = (p: Partial<SecurityAgentForm>) =>
    setForm((f) => ({ ...f, ...p }));
  const needsRecord = fn !== "register" && fn !== "report_mandate_breach";
  const hashLabel = HASH_LABELS[fn];

  async function submit() {
    if (formError !== null || blocked || pending) return;
    setDone(null);
    try {
      const result = await agent.mutateAsync({
        chainId,
        call: buildAgentCall(fn, form, loanId),
      });
      if (result.readyAt !== undefined) {
        setDone(scheduledCopy(result.hash, result.readyAt));
        return;
      }
      const id =
        result.recordId ?? (needsRecord ? Number(form.recordId) : null);
      setDone(
        `Done. Transaction ${result.hash}.${id == null ? "" : ` Record #${id}: its status in the Security records card updates once indexed.`}`,
      );
    } catch {
      return;
    }
  }

  return (
    <div
      className="flex flex-col gap-[12px]"
      data-testid="security-agent-section"
    >
      <span
        className="font-[family-name:var(--font-body)] text-[15px] leading-[21px]"
        style={{ color: INK_MUTED }}
      >
        Security agent
      </span>
      {!connected && (
        <p
          data-testid="security-agent-connect"
          className={NOTE_CLASS}
          style={{ color: INK_MUTED }}
        >
          {kind === "evm"
            ? "Connect the Security agent's Arbitrum One vault."
            : "Connect a Stellar wallet to act as the Security agent."}{" "}
          <ConnectWalletLink />
        </p>
      )}
      {connected && state === "no-role" && (
        <p
          data-testid="security-agent-no-role"
          className={NOTE_CLASS}
          style={{ color: INK_MUTED }}
        >
          {SECURITY_AGENT_NO_ROLE} Connected wallet: {address}.{" "}
          <RefreshWalletButton />
        </p>
      )}
      <Field label="Action">
        <SharedSelect
          data-testid="agent-action"
          value={fn}
          disabled={pending}
          onChange={(e) => {
            setFn(e.target.value as SecurityAgentFn);
            setDone(null);
            agent.reset();
          }}
        >
          {SECURITY_AGENT_ACTIONS.map((a) => (
            <option key={a.fn} value={a.fn}>
              {a.label}
            </option>
          ))}
        </SharedSelect>
      </Field>
      {fn === "release" && (
        <p
          data-testid="agent-release-help"
          className={NOTE_CLASS}
          style={{ color: INK_MUTED }}
        >
          {RELEASE_HELP}
        </p>
      )}
      {fn === "register" && (
        <>
          <Text
            label="Lot id (0 for a new lot)"
            value={form.lotId}
            disabled={pending || blocked}
            testId="agent-lot-id"
            onChange={(v) => patch({ lotId: v })}
          />
          <RecordFields
            form={form}
            disabled={pending || blocked}
            set={(r) => patch({ record: { ...form.record, ...r } })}
          />
        </>
      )}
      {needsRecord && (
        <Text
          label={fn === "handover" ? "From record id" : "Record id"}
          value={form.recordId}
          disabled={pending || blocked}
          testId="agent-record-id"
          onChange={(v) => patch({ recordId: v })}
        />
      )}
      {fn === "handover" && (
        <Text
          label="To record id"
          value={form.toRecordId}
          disabled={pending || blocked}
          testId="agent-to-record-id"
          onChange={(v) => patch({ toRecordId: v })}
        />
      )}
      {fn === "add_doc" && (
        <Select
          label="Document kind"
          value={form.docKind}
          options={SECURITY_DOC_KINDS}
          disabled={pending || blocked}
          testId="agent-doc-kind"
          onChange={(v) => patch({ docKind: v })}
        />
      )}
      {hashLabel && (
        <HashField
          label={hashLabel}
          value={form.hash}
          disabled={pending || blocked}
          testId="agent-hash"
          onChange={(v) => patch({ hash: v })}
        />
      )}
      {formError && !blocked && (
        <p role="alert" data-testid="agent-validation" className={NOTE_CLASS}>
          {formError}
        </p>
      )}
      {done && (
        <p data-testid="agent-result" className={`${NOTE_CLASS} break-all`}>
          {done}
        </p>
      )}
      {error && (
        <div role="alert" data-testid="agent-error">
          <InlineError message={error.message} details={error.details} />
          {fn === "release" && <p className={NOTE_CLASS}>{RELEASE_HELP}</p>}
        </div>
      )}
      <Button
        type="button"
        variant="primary-blue"
        size="m"
        data-testid="agent-submit"
        disabled={blocked || formError !== null || pending}
        onClick={() => void submit()}
      >
        {stageLabel(
          agent.stage,
          SECURITY_AGENT_ACTIONS.find((a) => a.fn === fn)!.label,
        )}
      </Button>
    </div>
  );
}
