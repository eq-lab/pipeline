// spec: docs/frontend/trustee-flows.md#transactions
import { createFileRoute } from "@tanstack/react-router";
import { useState, type ComponentProps } from "react";
import { InlineError, useCopyToClipboard } from "@pipeline/ui";
import {
  TX_PAGE_SIZE,
  isEvmTx,
  isPartialHash,
  txKey,
  useAbandonTransaction,
  useTrusteeTransactions,
  type TargetCall,
  type TrusteeEvmTransaction,
  type TrusteeTransaction,
  type TrusteeTransactionItem,
  type TxStatus,
} from "@/api/useTrusteeTransactions";
import { isStellarTarget, targetChainLabel } from "@/lib/targetChains";
import { AddressChip } from "@/components/detail/AddressChip";
import { CardTitle, DetailCard } from "@/components/detail/DetailCard";
import { KeyValueRow as BaseRow } from "@/components/detail/KeyValueRow";
import { StatusChip } from "@/components/detail/StatusChip";
import { LINE_COLOR, type StatusBand } from "@/components/detail/detailTokens";
import { Select } from "@/components/Select";
import { useToast } from "@/components/ToastProvider";
import { ENV } from "@/lib/env";
import { formatIsoDateTimeUtc } from "@/utils/formatDate";
import { toUserError } from "@/utils/userError";
import { TxDescription } from "./-tx-description";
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
  abandoned: "Abandoned",
};

const STATUS_BANDS: Record<TxStatus, StatusBand> = {
  not_on_chain: "attention",
  executed: "positive",
  failed: "negative",
  expired: "neutral",
  unknown: "neutral",
  abandoned: "neutral",
};

const ARBITRUM_ONE_CHAIN_ID = 42161;

const chainLabel = (chainId: number) =>
  chainId === ARBITRUM_ONE_CHAIN_ID
    ? "Arbitrum One"
    : isStellarTarget(chainId)
      ? "Stellar"
      : targetChainLabel(chainId);

const CHAIN_FILTER: [number, string][] = [
  [ENV.STELLAR_CHAIN_ID, "Stellar"],
  [ARBITRUM_ONE_CHAIN_ID, "Arbitrum One"],
];

const ABANDON_CONFIRM =
  "Mark this transaction as abandoned? If it is in fact still waiting in Fordefi, sending the same call again will create a duplicate.";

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

function Warnings({ tx }: { tx: TrusteeTransactionItem }) {
  return (
    <>
      {!tx.known && (
        <p role="alert" className={WARNING_CLASS}>
          Unknown contract or undescribed function — verify before approving.
        </p>
      )}
      {!isEvmTx(tx) && tx.signed_hash_mismatch && !tx.landed_hash && (
        <p role="alert" className={WARNING_CLASS}>
          Signed hash mismatch: the signed transaction hash is{" "}
          <code>{tx.signed_hash_mismatch}</code>, not this one.
        </p>
      )}
    </>
  );
}

function KeyValueRow(props: Omit<ComponentProps<typeof BaseRow>, "layout">) {
  return <BaseRow {...props} layout="stacked" />;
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
  evm,
}: {
  address: string;
  fn: string;
  args: TargetCall["args"];
  evm: boolean;
}) {
  const entries = Object.entries(args);
  return (
    <>
      <KeyValueRow label="Contract">
        {evm ? "" : `${contractName(address) ?? "Unknown contract"} `}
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

function AbandonControl({ tx }: { tx: TrusteeTransactionItem }) {
  const abandon = useAbandonTransaction();
  if (tx.status !== "not_on_chain") return null;
  const error = abandon.error
    ? toUserError(abandon.error, "Failed to mark as abandoned.")
    : null;
  return (
    <>
      <button
        type="button"
        disabled={abandon.isPending}
        className="self-start underline"
        onClick={() => {
          if (window.confirm(ABANDON_CONFIRM)) {
            abandon.mutate(tx);
          }
        }}
      >
        Mark as abandoned (rejected or lost in Fordefi)
      </button>
      {error && (
        <p role="alert" className={WARNING_CLASS}>
          {error.message}
        </p>
      )}
    </>
  );
}

function AbandonedRow({ tx }: { tx: TrusteeTransactionItem }) {
  return (
    <KeyValueRow label="Abandoned" isLast>
      {tx.abandoned_by ?? "—"} · {formatIsoDateTimeUtc(tx.abandoned_at)}
    </KeyValueRow>
  );
}

function StellarRows({ tx }: { tx: TrusteeTransaction }) {
  const copyHash = useCopyHash();
  return (
    <>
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
        isLast={!tx.landed_hash && tx.status !== "abandoned"}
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
      {tx.status === "abandoned" && <AbandonedRow tx={tx} />}
      <details>
        <summary tabIndex={0}>Raw XDR</summary>
        <pre className="break-all whitespace-pre-wrap">{tx.unsigned_xdr}</pre>
      </details>
      <AbandonControl tx={tx} />
    </>
  );
}

function EvmRows({ tx }: { tx: TrusteeEvmTransaction }) {
  const copyHash = useCopyHash();
  return (
    <>
      <KeyValueRow label="Vault">
        <AddressChip value={tx.vault_address} />
      </KeyValueRow>
      <KeyValueRow label="Status">
        <StatusChip
          band={STATUS_BANDS[tx.status]}
          label={STATUS_LABELS[tx.status]}
        />
      </KeyValueRow>
      {tx.block != null && (
        <KeyValueRow label="Block">
          {tx.block} · {formatIsoDateTimeUtc(tx.closed_at)}
        </KeyValueRow>
      )}
      {tx.reported_hash && (
        <KeyValueRow label="Reported as">
          <button
            type="button"
            title="Copy hash"
            className="break-all"
            onClick={() => copyHash(tx.reported_hash!)}
          >
            {tx.reported_hash}
          </button>
        </KeyValueRow>
      )}
      <KeyValueRow
        label={tx.reported_hash ? "Landed as" : "Hash"}
        isLast={tx.status !== "abandoned"}
      >
        {tx.hash ? (
          <>
            <button
              type="button"
              title="Copy hash"
              className="break-all"
              onClick={() => copyHash(tx.hash!)}
            >
              {tx.hash}
            </button>
            {tx.chain_id === ARBITRUM_ONE_CHAIN_ID && (
              <>
                {" "}
                <a
                  href={`https://arbiscan.io/tx/${tx.hash}`}
                  target="_blank"
                  rel="noreferrer"
                  className="underline"
                >
                  Arbiscan
                </a>
              </>
            )}
          </>
        ) : (
          "Not reported yet"
        )}
      </KeyValueRow>
      {tx.status === "abandoned" && <AbandonedRow tx={tx} />}
      <AbandonControl tx={tx} />
    </>
  );
}

function TxModal({
  tx,
  onClose,
}: {
  tx: TrusteeTransactionItem;
  onClose: () => void;
}) {
  const dialogRef = useLpReviewDialog<HTMLDivElement>(onClose, false);
  const evm = isEvmTx(tx);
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
          <KeyValueRow label="Description">
            <TxDescription tx={tx} />
          </KeyValueRow>
          <CallRows
            address={tx.contract_address}
            fn={tx.function}
            args={tx.args}
            evm={evm}
          />
          {tx.target && (
            <>
              <CardTitle>Nested call</CardTitle>
              <CallRows
                address={tx.target.contract_address}
                fn={tx.target.function}
                args={tx.target.args}
                evm={evm}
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
          {evm ? <EvmRows tx={tx} /> : <StellarRows tx={tx} />}
        </DetailCard>
      </div>
    </div>
  );
}

function TxCard({
  tx,
  onOpen,
}: {
  tx: TrusteeTransactionItem;
  onOpen: () => void;
}) {
  const copyHash = useCopyHash();
  const hash = tx.hash;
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
        <span data-testid="tx-chain">{chainLabel(tx.chain_id)}</span>
        {hash ? (
          <button
            type="button"
            title={hash}
            aria-label="Copy hash"
            className="font-mono"
            onClick={(e) => {
              e.stopPropagation();
              copyHash(hash);
            }}
          >
            {`${hash.slice(0, 8)}…${hash.slice(-6)}`}
          </button>
        ) : (
          <span>No hash yet</span>
        )}
        <StatusChip
          band={STATUS_BANDS[tx.status]}
          label={STATUS_LABELS[tx.status]}
        />
      </div>
      <div>
        {tx.initiator_email ?? "—"} ({tx.initiator_role})
      </div>
      <TxDescription tx={tx} />
      <Warnings tx={tx} />
    </div>
  );
}

function Transactions() {
  const [hash, setHash] = useState(
    () => new URLSearchParams(window.location.search).get("hash") ?? "",
  );
  const [status, setStatus] = useState("");
  const [chainId, setChainId] = useState("");
  const [page, setPage] = useState(0);
  const [selected, setSelected] = useState<string | null>(null);
  const query = useTrusteeTransactions(hash, status, page, chainId);
  const fetched = query.data?.items ?? [];
  const items = fetched.slice(0, TX_PAGE_SIZE);
  const current = items.find((t) => txKey(t) === selected);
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
      <Select
        aria-label="Chain filter"
        value={chainId}
        onChange={(e) => {
          setChainId(e.target.value);
          setPage(0);
        }}
        className="self-start"
      >
        <option value="">All chains</option>
        {CHAIN_FILTER.map(([id, label]) => (
          <option key={id} value={String(id)}>
            {label}
          </option>
        ))}
      </Select>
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
              key={txKey(tx)}
              tx={tx}
              onOpen={() => setSelected(txKey(tx))}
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
