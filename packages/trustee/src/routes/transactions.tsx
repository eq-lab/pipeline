// spec: docs/frontend/trustee-flows.md#transactions
import { createFileRoute } from "@tanstack/react-router";
import { useState } from "react";
import { InlineError } from "@pipeline/ui";
import {
  TX_PAGE_SIZE,
  isPartialHash,
  useTrusteeTransactions,
  type TargetCall,
  type TrusteeTransaction,
  type TxStatus,
} from "@/api/useTrusteeTransactions";
import { ENV } from "@/lib/env";
import { formatIsoDateTimeUtc } from "@/utils/formatDate";
import { toUserError } from "@/utils/userError";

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
  not_on_chain: "Not on chain yet (awaiting approvals or cancelled)",
  executed: "Executed",
  failed: "Failed",
  expired: "Expired",
  unknown: "Unknown",
};

const WARNING_CLASS =
  "rounded-[4px] border border-solid border-[color:var(--color-pipeline-negative)] bg-[rgba(192,57,43,0.06)] px-3 py-2 text-[14px] text-[color:var(--color-pipeline-ink)]";
const CELL = "px-[14px] py-[12px] align-top text-[14px] break-words";

function Warnings({ tx }: { tx: TrusteeTransaction }) {
  return (
    <>
      {!tx.known && (
        <p role="alert" className={WARNING_CLASS}>
          Unknown contract or undescribed function — verify before approving.
        </p>
      )}
      {tx.signed_hash_mismatch && (
        <p role="alert" className={WARNING_CLASS}>
          Signed hash mismatch: the signed transaction hash is{" "}
          <code>{tx.signed_hash_mismatch}</code>, not this one.
        </p>
      )}
    </>
  );
}

function CopyHash({ hash }: { hash: string }) {
  return (
    <span className="inline-flex items-center gap-2">
      <code title={hash}>{`${hash.slice(0, 8)}…${hash.slice(-6)}`}</code>
      <button
        type="button"
        aria-label="Copy hash"
        onClick={() => void navigator.clipboard.writeText(hash)}
        className="rounded-[4px] border border-solid px-2 text-[12px]"
      >
        Copy
      </button>
    </span>
  );
}

function ArgsTable({ args }: { args: Record<string, unknown> }) {
  const entries = Object.entries(args);
  if (entries.length === 0) return <p>No arguments.</p>;
  return (
    <table className="w-full text-left">
      <thead>
        <tr>
          <th className={CELL}>Argument</th>
          <th className={CELL}>Value</th>
        </tr>
      </thead>
      <tbody>
        {entries.map(([name, value]) => (
          <tr key={name}>
            <td className={CELL}>{name}</td>
            <td className={CELL}>
              {typeof value === "string" ? value : JSON.stringify(value)}
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function Call({
  title,
  address,
  fn,
  args,
}: {
  title: string;
  address: string;
  fn: string;
  args: TargetCall["args"];
}) {
  return (
    <section className="flex flex-col gap-2">
      <h3 className="text-[16px] font-bold">{title}</h3>
      <p className="break-all">
        Contract: {contractName(address) ?? "Unknown contract"} ({address})
      </p>
      <p>
        Function: <code>{fn}</code>
      </p>
      <ArgsTable args={args} />
    </section>
  );
}

function DetailCard({ tx }: { tx: TrusteeTransaction }) {
  return (
    <section
      aria-label="Transaction details"
      data-testid="tx-detail"
      className="flex flex-col gap-3 rounded-[4px] bg-[color:var(--color-pipeline-surface)] p-[24px] text-[14px]"
    >
      <h2 className="text-[20px]">{tx.description}</h2>
      <Warnings tx={tx} />
      <Call
        title="Contract call"
        address={tx.contract_address}
        fn={tx.function}
        args={tx.args}
      />
      {tx.target && (
        <Call
          title="Nested call"
          address={tx.target.contract_address}
          fn={tx.target.function}
          args={tx.target.args}
        />
      )}
      <p>
        Initiator: {tx.initiator_email ?? "—"} ({tx.initiator_role})
      </p>
      <p>Created: {formatIsoDateTimeUtc(tx.created_at)}</p>
      <p>Valid until: {formatIsoDateTimeUtc(tx.valid_until)}</p>
      <p>Status: {STATUS_LABELS[tx.status]}</p>
      {tx.ledger != null && (
        <p>
          Landed in ledger {tx.ledger} at {formatIsoDateTimeUtc(tx.closed_at)}
        </p>
      )}
      <p className="break-all">Hash: {tx.hash}</p>
      <details>
        <summary>Raw XDR</summary>
        <pre className="break-all whitespace-pre-wrap">{tx.unsigned_xdr}</pre>
      </details>
    </section>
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
      <div className="flex gap-3">
        <input
          type="search"
          aria-label="Search by hash"
          placeholder="Search by transaction hash"
          value={hash}
          onChange={(e) => {
            setHash(e.target.value);
            setPage(0);
          }}
          className="min-w-0 flex-1 rounded-[4px] border border-solid px-3 py-2"
        />
        <select
          aria-label="Status filter"
          value={status}
          onChange={(e) => {
            setStatus(e.target.value);
            setPage(0);
          }}
          className="rounded-[4px] border border-solid px-3 py-2"
        >
          <option value="">All statuses</option>
          {Object.entries(STATUS_LABELS).map(([value, label]) => (
            <option key={value} value={value}>
              {label}
            </option>
          ))}
        </select>
      </div>

      {current && <DetailCard tx={current} />}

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
        <table className="w-full text-left" data-testid="tx-table">
          <thead>
            <tr>
              {["Time", "Description", "Initiator", "Status", "Hash"].map(
                (h) => (
                  <th key={h} className={CELL}>
                    {h}
                  </th>
                ),
              )}
            </tr>
          </thead>
          <tbody>
            {items.map((tx) => (
              <tr
                key={`${tx.chain_id}-${tx.hash}`}
                data-testid="tx-row"
                className="border-t border-solid"
              >
                <td className={CELL}>{formatIsoDateTimeUtc(tx.created_at)}</td>
                <td className={CELL}>
                  <button
                    type="button"
                    className="text-left underline"
                    onClick={() => setSelected(tx.hash)}
                  >
                    {tx.description}
                  </button>
                  <Warnings tx={tx} />
                </td>
                <td className={CELL}>
                  {tx.initiator_email ?? "—"}
                  <br />
                  {tx.initiator_role}
                </td>
                <td className={CELL}>{STATUS_LABELS[tx.status]}</td>
                <td className={CELL}>
                  <CopyHash hash={tx.hash} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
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
