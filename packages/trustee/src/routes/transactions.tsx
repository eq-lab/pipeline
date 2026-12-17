// spec: docs/frontend/trustee-flows.md#transactions
import { createFileRoute } from "@tanstack/react-router";
import { useState } from "react";
import { InlineError, useCopyToClipboard } from "@pipeline/ui";
import {
  TX_PAGE_SIZE,
  isPartialHash,
  useTrusteeTransactions,
  type TargetCall,
  type TrusteeTransaction,
  type TxStatus,
} from "@/api/useTrusteeTransactions";
import { AddressChip } from "@/components/detail/AddressChip";
import { CardTitle, DetailCard } from "@/components/detail/DetailCard";
import { KeyValueRow } from "@/components/detail/KeyValueRow";
import { StatusChip } from "@/components/detail/StatusChip";
import { LINE_COLOR, type StatusBand } from "@/components/detail/detailTokens";
import { useToast } from "@/components/ToastProvider";
import { ENV } from "@/lib/env";
import { formatIsoDateTimeUtc } from "@/utils/formatDate";
import { toUserError } from "@/utils/userError";
import { useLpReviewDialog } from "./-useLpReviewDialog";

// Names of the Stellar contracts this build is configured with; the API
// describes transactions against the same set (#2843).
function contractName(address: string): string | null {
  const configured: [string, string][] = [
    [ENV.STELLAR_LOAN_REGISTRY_ID, "LoanRegistry"],
    [ENV.STELLAR_LOAN_REGISTRY_EXECUTOR_ID, "AccessManager"],
    [ENV.STELLAR_YIELD_MINTER_ID, "Minter"],
    [ENV.STELLAR_SECURITY_REGISTRY_ID, "SecurityRegistry"],
    [ENV.STELLAR_DEAL_TOKEN_FACTORY_ID, "DealTokenFactory"],
  ];
  return configured.find(([id]) => id && id === address)?.[1] ?? null;
}

const STATUS_LABELS: Record<TxStatus, string> = {
  not_on_chain: "Not on chain",
  executed: "Executed",
  failed: "Failed",
  expired: "Expired",
  unknown: "Unknown",
};

const STATUS_BANDS: Record<TxStatus, StatusBand> = {
  not_on_chain: "attention",
  executed: "positive",
  failed: "negative",
  expired: "neutral",
  unknown: "neutral",
};

const TABS: [string, string][] = [
  ["", "All"],
  ...Object.entries(STATUS_LABELS),
];

const WARNING_CLASS =
  "rounded-[4px] border border-solid border-[color:var(--color-pipeline-negative)] bg-[rgba(192,57,43,0.06)] px-3 py-2 text-[14px] text-[color:var(--color-pipeline-ink)]";

function StatusTabs({
  active,
  onSelect,
}: {
  active: string;
  onSelect: (status: string) => void;
}) {
  return (
    <div
      className="flex flex-wrap items-start gap-[2px] self-start rounded-[4px] bg-[rgba(191,189,187,0.12)] p-[4px]"
      style={{ border: `1px solid ${LINE_COLOR}` }}
      role="tablist"
      aria-label="Status filter"
      data-testid="tx-tabs"
    >
      {TABS.map(([value, label]) => (
        <button
          key={value}
          type="button"
          role="tab"
          aria-selected={value === active}
          onClick={() => onSelect(value)}
          className={`rounded-[4px] px-[16px] py-[9px] font-[family-name:var(--font-body)] text-[16px] whitespace-nowrap ${
            value === active
              ? "bg-[color:var(--color-pipeline-surface)] text-[color:var(--color-pipeline-ink)]"
              : "text-[color:var(--color-pipeline-ink-muted)]"
          }`}
        >
          {label}
        </button>
      ))}
    </div>
  );
}

function Warnings({ tx }: { tx: TrusteeTransaction }) {
  return (
    <>
      {!tx.known && (
        <p role="alert" className={WARNING_CLASS}>
          Unknown contract or undescribed function — verify before approving.
        </p>
      )}
      {tx.signed_hash_mismatch && !tx.landed_hash && (
        <p role="alert" className={WARNING_CLASS}>
          Signed hash mismatch: the signed transaction hash is{" "}
          <code>{tx.signed_hash_mismatch}</code>, not this one.
        </p>
      )}
    </>
  );
}

function useCopyHash() {
  const { showToast } = useToast();
  const { copy } = useCopyToClipboard();
  return (hash: string) => {
    void copy(hash).then((ok) => {
      if (ok) showToast("Hash copied");
    });
  };
}

function CallRows({
  address,
  fn,
  args,
}: {
  address: string;
  fn: string;
  args: TargetCall["args"];
}) {
  const entries = Object.entries(args);
  return (
    <>
      <KeyValueRow label="Contract">
        {contractName(address) ?? "Unknown contract"}{" "}
        <AddressChip value={address} />
      </KeyValueRow>
      <KeyValueRow label="Function">
        <code>{fn}</code>
      </KeyValueRow>
      {entries.length === 0 ? (
        <KeyValueRow label="Arguments">None</KeyValueRow>
      ) : (
        entries.map(([name, value]) => (
          <KeyValueRow key={name} label={name} tag="argument">
            {typeof value === "string" ? value : JSON.stringify(value)}
          </KeyValueRow>
        ))
      )}
    </>
  );
}

function TxModal({
  tx,
  onClose,
}: {
  tx: TrusteeTransaction;
  onClose: () => void;
}) {
  const dialogRef = useLpReviewDialog<HTMLDivElement>(onClose, false);
  const copyHash = useCopyHash();
  return (
    <div
      className="bg-pipeline-ink/40 fixed inset-0 z-50 flex items-center justify-center px-4"
      data-testid="tx-backdrop"
      onClick={onClose}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="tx-title"
        tabIndex={-1}
        data-testid="tx-detail"
        className="max-h-[90vh] w-full max-w-[720px] overflow-y-auto"
        onClick={(e) => e.stopPropagation()}
      >
        <DetailCard className="gap-[8px] p-[26px]">
          <div className="flex items-start justify-between gap-4">
            <CardTitle id="tx-title">Transaction</CardTitle>
            <button
              type="button"
              aria-label="Close"
              onClick={onClose}
              className="text-[24px] leading-none"
            >
              ×
            </button>
          </div>
          <Warnings tx={tx} />
          <KeyValueRow label="Description">{tx.description}</KeyValueRow>
          <CallRows
            address={tx.contract_address}
            fn={tx.function}
            args={tx.args}
          />
          {tx.target && (
            <>
              <CardTitle>Nested call</CardTitle>
              <CallRows
                address={tx.target.contract_address}
                fn={tx.target.function}
                args={tx.target.args}
              />
            </>
          )}
          <KeyValueRow label="Initiator">
            {tx.initiator_email ?? "—"}
          </KeyValueRow>
          <KeyValueRow label="Role">{tx.initiator_role}</KeyValueRow>
          <KeyValueRow label="Created">
            {formatIsoDateTimeUtc(tx.created_at)}
          </KeyValueRow>
          <KeyValueRow label="Valid until">
            {formatIsoDateTimeUtc(tx.valid_until)}
          </KeyValueRow>
          <KeyValueRow label="Status">
            <StatusChip
              band={STATUS_BANDS[tx.status]}
              label={STATUS_LABELS[tx.status]}
            />
          </KeyValueRow>
          {tx.ledger != null && (
            <KeyValueRow label="Ledger">
              {tx.ledger} · {formatIsoDateTimeUtc(tx.closed_at)}
            </KeyValueRow>
          )}
          <KeyValueRow
            label={tx.landed_hash ? "Signed as" : "Hash"}
            isLast={!tx.landed_hash}
          >
            <button
              type="button"
              title="Copy hash"
              className="break-all"
              onClick={() => copyHash(tx.hash)}
            >
              {tx.hash}
            </button>
          </KeyValueRow>
          {tx.landed_hash && (
            <KeyValueRow label="Landed as" isLast>
              <button
                type="button"
                title="Copy hash"
                className="break-all"
                onClick={() => copyHash(tx.landed_hash!)}
              >
                {tx.landed_hash}
              </button>
            </KeyValueRow>
          )}
          <details>
            <summary tabIndex={0}>Raw XDR</summary>
            <pre className="break-all whitespace-pre-wrap">
              {tx.unsigned_xdr}
            </pre>
          </details>
        </DetailCard>
      </div>
    </div>
  );
}

function TxCard({
  tx,
  onOpen,
}: {
  tx: TrusteeTransaction;
  onOpen: () => void;
}) {
  const copyHash = useCopyHash();
  return (
    <div
      role="button"
      tabIndex={0}
      data-testid="tx-row"
      onClick={onOpen}
      onKeyDown={(e) => {
        if (e.target === e.currentTarget && ["Enter", " "].includes(e.key)) {
          e.preventDefault();
          onOpen();
        }
      }}
      className="flex cursor-pointer flex-col gap-[6px] rounded-[4px] bg-[color:var(--color-pipeline-surface)] p-[20px] text-[14px]"
    >
      <div className="flex flex-wrap items-center gap-[12px]">
        <span>{formatIsoDateTimeUtc(tx.created_at)}</span>
        <button
          type="button"
          title={tx.hash}
          aria-label="Copy hash"
          className="font-mono"
          onClick={(e) => {
            e.stopPropagation();
            copyHash(tx.hash);
          }}
        >
          {`${tx.hash.slice(0, 8)}…${tx.hash.slice(-6)}`}
        </button>
        <StatusChip
          band={STATUS_BANDS[tx.status]}
          label={STATUS_LABELS[tx.status]}
        />
      </div>
      <div>
        {tx.initiator_email ?? "—"} ({tx.initiator_role})
      </div>
      <div>{tx.description}</div>
      <Warnings tx={tx} />
    </div>
  );
}

function Transactions() {
  const [hash, setHash] = useState("");
  const [status, setStatus] = useState("");
  const [page, setPage] = useState(0);
  const [selected, setSelected] = useState<string | null>(null);
  const query = useTrusteeTransactions(hash, status, page);
  const fetched = query.data?.items ?? [];
  const items = fetched.slice(0, TX_PAGE_SIZE);
  const current = items.find((t) => t.hash === selected);
  const error = query.error
    ? toUserError(query.error, "Failed to load transactions.")
    : null;

  return (
    <main className="mx-auto flex w-full max-w-[1200px] flex-col gap-[26px] px-4 py-12 md:px-8">
      <h1 className="font-[family-name:var(--font-display)] text-[64px] leading-[64px] text-[rgba(56,55,53,0.3)]">
        Transactions
      </h1>
      <StatusTabs
        active={status}
        onSelect={(s) => {
          setStatus(s);
          setPage(0);
        }}
      />
      <input
        type="search"
        aria-label="Search by hash"
        placeholder="Search by transaction hash"
        value={hash}
        onChange={(e) => {
          setHash(e.target.value);
          setPage(0);
        }}
        className="min-w-0 rounded-[4px] border border-solid px-3 py-2"
      />

      {current && <TxModal tx={current} onClose={() => setSelected(null)} />}

      {error ? (
        <InlineError
          message={error.message}
          details={error.details ?? undefined}
        />
      ) : isPartialHash(hash) ? (
        <p>Enter the full 64-character transaction hash.</p>
      ) : query.isLoading ? (
        <p aria-busy="true">Loading…</p>
      ) : items.length === 0 ? (
        <p>No transactions found.</p>
      ) : (
        <div className="flex flex-col gap-[12px]" data-testid="tx-list">
          {items.map((tx) => (
            <TxCard
              key={`${tx.chain_id}-${tx.hash}`}
              tx={tx}
              onOpen={() => setSelected(tx.hash)}
            />
          ))}
        </div>
      )}

      <div className="flex gap-3">
        <button
          type="button"
          disabled={page === 0}
          onClick={() => setPage((p) => p - 1)}
        >
          Previous
        </button>
        <button
          type="button"
          disabled={fetched.length <= TX_PAGE_SIZE}
          onClick={() => setPage((p) => p + 1)}
        >
          Next
        </button>
      </div>
    </main>
  );
}

export const Route = createFileRoute("/transactions")({
  component: Transactions,
});
