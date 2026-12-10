// spec: docs/frontend/trustee-flows.md#cash-management--bank-wire-outs
import { useEffect, useMemo, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import {
  readPlusdAuthorization,
  readWireInRefHashSeen,
  wireInReturnRefHash,
  type PlusdAuthorization,
  type WireOutRecord,
} from "@pipeline/wallet-connect";
import { useSessionState } from "@/auth/sessionStore";
import { useCashBook, type CashBookWireOut } from "@/api/useCashBook";
import { ensureMinterPlusdId, useMinterPlusdId } from "@/api/useEscrowedWires";
import {
  fetchWireOutRecord,
  useCancelWireOut,
  useSettleWireOut,
  useWireOutRecords,
} from "@/api/useWireOuts";
import { ENV } from "@/lib/env";
import { targetChainLabel } from "@/lib/targetChains";
import { cashBookError } from "@/lib/wireEscrow";
import type { SettlementBankAccountDetails } from "@/api/useLp";
import {
  wireOutBankAccountState,
  type WireOutBankAccountState,
} from "@/lib/settlementBankAccount";
import {
  NOT_PENDING_COPY,
  REUSED_BANK_REFERENCE_COPY,
  rawToDecimal7,
  settleFormError,
  todayUtcDateInput,
  valueDateSeconds,
  wireOutErrorCopy,
  wireOutRowState,
  wireOutStateLabel,
  wireOutStateReason,
  type WireOutChainState,
} from "@/lib/wireOut";
import { chainKindOf } from "./-settlementAddresses";
import { formatIsoDateTimeUtc, formatIsoDateUtc } from "@/utils/formatDate";
import { formatUsdExact } from "@/utils/formatUsd";
import type { UserFacingError } from "@/utils/userError";

export const WIRE_OUT_REFETCH_MS = 30_000;
export const WIRE_OUT_PENDING_REFETCH_MS = 5_000;
export const WIRE_OUT_PENDING_WINDOW_MS = 120_000;

export type WireOutSectionState =
  | "unsupported"
  | "loading"
  | "error"
  | "empty"
  | "ready";

export interface WireOutRow {
  id: number;
  status: CashBookWireOut["status"];
  lenderName: string;
  lpId: number | null;
  lp: string;
  amount: string;
  amountRaw: string;
  requestedAt: string;
  settledAt: string;
  valueDate: string;
  refHash: string | null;
  cancelledAt: string;
  chainState: WireOutChainState | null;
  chainLabel: string;
  record: WireOutRecord | null;
  bankAccount: SettlementBankAccountDetails | null;
  bankAccountState: WireOutBankAccountState;
}

export interface SettleDialogState {
  row: WireOutRow;
  record: WireOutRecord;
  amountInput: string;
  valueDateInput: string;
  reference: string;
  refHash: string | null;
  error: UserFacingError | null;
  submitting: boolean;
}

export type CancelPhase =
  | "reading"
  | "authorized"
  | "not-authorized"
  | "no-trustline"
  | "read-error";

export interface CancelDialogState {
  row: WireOutRow;
  phase: CancelPhase;
  error: UserFacingError | null;
  submitting: boolean;
}

export type WireOutResult =
  | { kind: "settled"; id: number }
  | { kind: "cancelled"; id: number; lp: string };

export function wireOutResultMessage(result: WireOutResult): string {
  const indexed = "It updates in this list once approved and indexed.";
  if (result.kind === "settled") {
    return `Settling wire-out #${result.id} sent for approval; the escrowed PLUSD is burned once it lands. ${indexed}`;
  }
  return `Cancelling wire-out #${result.id} sent for approval; the PLUSD returns to ${result.lp} once it lands. ${indexed}`;
}

export function plusdAmount(amount: string): string {
  return `${formatUsdExact(amount).slice(1)} PLUSD`;
}

export function settleValidation(state: SettleDialogState): string | null {
  return settleFormError({
    amountInput: state.amountInput,
    amountRaw: state.record.amount,
    valueDateInput: state.valueDateInput,
    today: todayUtcDateInput(),
    reference: state.reference,
  });
}

function readFailure(message: string, error: unknown): UserFacingError {
  return {
    message,
    details: error instanceof Error ? error.message : String(error),
    isSpecific: true,
  };
}

function notPending(chain: WireOutRecord): UserFacingError {
  return {
    message: NOT_PENDING_COPY,
    details: `wire_out(${chain.id}) status is ${chain.status}`,
    isSpecific: true,
  };
}

function rpcOptions() {
  return {
    rpcUrl: ENV.STELLAR_RPC_URL,
    networkPassphrase: ENV.STELLAR_NETWORK_PASSPHRASE,
  };
}

export function useWireOutsSection() {
  const chainId = useSessionState().chainId ?? ENV.STELLAR_CHAIN_ID;
  const kind = chainKindOf(chainId);
  const chainLabel = targetChainLabel(chainId);
  const stellar = kind === "stellar";
  const queryClient = useQueryClient();
  const settleMutation = useSettleWireOut();
  const cancelMutation = useCancelWireOut();
  const [settle, setSettle] = useState<SettleDialogState | null>(null);
  const [cancel, setCancel] = useState<CancelDialogState | null>(null);
  const [lastResult, setLastResult] = useState<WireOutResult | null>(null);
  const [expired, setExpired] = useState<ReadonlySet<number>>(() => new Set());
  const [expandedBankIds, setExpandedBankIds] = useState<ReadonlySet<number>>(
    () => new Set(),
  );
  const [pendingIds, setPendingIds] = useState<number[]>([]);
  const timers = useRef(new Map<number, ReturnType<typeof setTimeout>>());
  const token = useRef(0);

  const fastPoll = pendingIds.some((id) => !expired.has(id));
  const cashBook = useCashBook(chainId, {
    enabled: stellar,
    refetchMs: fastPoll ? WIRE_OUT_PENDING_REFETCH_MS : WIRE_OUT_REFETCH_MS,
  });
  const served = useMemo(() => cashBook.data?.wire_outs ?? [], [cashBook.data]);
  const pendingServed = served.filter((w) => w.status === "Pending");
  const reads = useWireOutRecords(
    pendingServed.map((w) => w.id),
    stellar,
  );
  useMinterPlusdId(stellar);

  const rows: WireOutRow[] = served.map((wire: CashBookWireOut) => {
    const readIndex = pendingServed.findIndex((w) => w.id === wire.id);
    const read = readIndex === -1 ? undefined : reads[readIndex];
    const chainState =
      readIndex === -1
        ? null
        : wireOutRowState(wire.status, {
            data: read?.data,
            isPending: read?.isPending ?? true,
            isError: read?.isError ?? false,
          });
    return {
      id: wire.id,
      status: wire.status,
      lenderName: wire.lp_legal_name ?? "—",
      lpId: wire.lp_id ?? null,
      lp: wire.lp,
      amount: plusdAmount(wire.amount),
      amountRaw: wire.amount,
      requestedAt: formatIsoDateTimeUtc(wire.requested_at),
      settledAt: formatIsoDateTimeUtc(wire.settled_at),
      valueDate: formatIsoDateUtc(wire.value_date),
      refHash: wire.ref_hash ?? null,
      cancelledAt: formatIsoDateTimeUtc(wire.cancelled_at),
      chainState,
      chainLabel:
        chainState === null
          ? "—"
          : wireOutStateLabel(chainState, read?.data?.status),
      record: read?.data ?? null,
      bankAccount: wire.bank_account ?? null,
      bankAccountState: wireOutBankAccountState(wire),
    };
  });

  const pendingKey = rows
    .filter((r) => r.chainState?.endsWith("pending-index"))
    .map((r) => r.id)
    .join(",");
  useEffect(() => {
    const ids = pendingKey === "" ? [] : pendingKey.split(",").map(Number);
    setPendingIds(ids);
    for (const id of ids) {
      if (timers.current.has(id)) continue;
      timers.current.set(
        id,
        setTimeout(
          () => setExpired((prev) => new Set(prev).add(id)),
          WIRE_OUT_PENDING_WINDOW_MS,
        ),
      );
    }
    for (const [id, timer] of [...timers.current]) {
      if (ids.includes(id)) continue;
      clearTimeout(timer);
      timers.current.delete(id);
    }
  }, [pendingKey]);
  useEffect(() => {
    const live = timers.current;
    return () => {
      for (const timer of live.values()) clearTimeout(timer);
    };
  }, []);

  const minterMismatch =
    !!cashBook.data &&
    !!ENV.STELLAR_YIELD_MINTER_ID &&
    cashBook.data.minter !== ENV.STELLAR_YIELD_MINTER_ID;
  const busy = !!settle?.submitting || !!cancel?.submitting;

  function actionReason(row: WireOutRow): string | null {
    if (
      !ENV.STELLAR_YIELD_MINTER_ID ||
      !ENV.STELLAR_LOAN_REGISTRY_EXECUTOR_ID
    ) {
      return "Bank wire-out actions are not configured for this environment.";
    }
    if (minterMismatch) {
      return "The app's minter differs from the server's cash-book minter.";
    }
    if (row.chainState !== null && row.chainState !== "confirmed") {
      return wireOutStateReason(row.chainState, row.record?.status);
    }
    if (busy) return "Another action is in flight. Wait for it to finish.";
    return null;
  }

  function toggleBankAccount(id: number) {
    setExpandedBankIds((prev) => {
      const next = new Set(prev);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  }

  function closeSettle() {
    if (settle?.submitting) return;
    token.current += 1;
    setSettle(null);
    settleMutation.reset();
  }

  function openSettle(row: WireOutRow) {
    if (actionReason(row) !== null || !row.record) return;
    settleMutation.reset();
    token.current += 1;
    setSettle({
      row,
      record: row.record,
      amountInput: rawToDecimal7(row.record.amount),
      valueDateInput: todayUtcDateInput(),
      reference: "",
      refHash: null,
      error: null,
      submitting: false,
    });
  }

  function patchSettle(next: Partial<SettleDialogState>) {
    setSettle((prev) => (prev ? { ...prev, ...next } : prev));
  }

  function setAmountInput(amountInput: string) {
    patchSettle({ amountInput, error: null });
  }

  function setValueDateInput(valueDateInput: string) {
    patchSettle({ valueDateInput, error: null });
  }

  function setReference(reference: string) {
    patchSettle({ reference, refHash: null, error: null });
    if (reference.trim() === "") return;
    const mine = ++token.current;
    void wireInReturnRefHash(reference).then((refHash) => {
      if (mine !== token.current) return;
      patchSettle({ refHash });
    });
  }

  async function confirmSettle() {
    if (!settle || busy) return;
    if (settleValidation(settle) !== null) return;
    const { row, amountInput, valueDateInput, reference } = settle;
    const mine = token.current;
    patchSettle({ submitting: true, error: null });
    try {
      const refHash = await wireInReturnRefHash(reference);
      const seen = await readWireInRefHashSeen({
        minterId: ENV.STELLAR_YIELD_MINTER_ID,
        refHash,
        ...rpcOptions(),
      });
      if (mine !== token.current) return;
      if (seen) {
        patchSettle({
          submitting: false,
          refHash,
          error: {
            message: REUSED_BANK_REFERENCE_COPY,
            details: `ref_hash_seen(${refHash}) is true`,
            isSpecific: true,
          },
        });
        return;
      }
      const chain = await fetchWireOutRecord(row.id);
      if (mine !== token.current) return;
      if (chain.status !== "Pending") {
        patchSettle({ submitting: false, error: notPending(chain) });
        return;
      }
      const mismatch = settleFormError({
        amountInput,
        amountRaw: chain.amount,
        valueDateInput,
        today: todayUtcDateInput(),
        reference,
      });
      if (mismatch !== null) {
        patchSettle({
          submitting: false,
          error: {
            message: mismatch,
            details: `wire_out(${chain.id}).amount is ${chain.amount}`,
            isSpecific: true,
          },
        });
        return;
      }
      try {
        await settleMutation.mutateAsync({
          id: row.id,
          amountRaw: chain.amount,
          valueDate: valueDateSeconds(valueDateInput),
          refHash,
        });
      } catch (error) {
        patchSettle({
          submitting: false,
          error: wireOutErrorCopy("settle_wire_out", error),
        });
        return;
      }
      setLastResult({ kind: "settled", id: row.id });
      token.current += 1;
      setSettle(null);
    } catch (error) {
      if (mine !== token.current) return;
      patchSettle({
        submitting: false,
        error: wireOutErrorCopy("settle_wire_out", error),
      });
    }
  }

  function closeCancel() {
    if (cancel?.submitting) return;
    token.current += 1;
    setCancel(null);
    cancelMutation.reset();
  }

  async function readAuthorization(lp: string): Promise<PlusdAuthorization> {
    const plusdId = await ensureMinterPlusdId(queryClient);
    return readPlusdAuthorization({
      plusdId,
      address: lp,
      ...rpcOptions(),
    });
  }

  async function openCancel(row: WireOutRow) {
    if (actionReason(row) !== null) return;
    cancelMutation.reset();
    const mine = ++token.current;
    setCancel({ row, phase: "reading", error: null, submitting: false });
    try {
      const phase = await readAuthorization(row.lp);
      if (mine !== token.current) return;
      setCancel({ row, phase, error: null, submitting: false });
    } catch (error) {
      if (mine !== token.current) return;
      setCancel({
        row,
        phase: "read-error",
        error: readFailure(
          "Could not check the lender's PLUSD authorisation.",
          error,
        ),
        submitting: false,
      });
    }
  }

  function patchCancel(next: Partial<CancelDialogState>) {
    setCancel((prev) => (prev ? { ...prev, ...next } : prev));
  }

  async function confirmCancel() {
    if (!cancel || cancel.phase !== "authorized" || busy) return;
    const { row } = cancel;
    const mine = token.current;
    patchCancel({ submitting: true, error: null });
    try {
      const chain = await fetchWireOutRecord(row.id);
      if (mine !== token.current) return;
      if (chain.status !== "Pending") {
        patchCancel({ submitting: false, error: notPending(chain) });
        return;
      }
      const auth = await readAuthorization(chain.lp);
      if (mine !== token.current) return;
      if (auth !== "authorized") {
        patchCancel({ submitting: false, phase: auth });
        return;
      }
      try {
        await cancelMutation.mutateAsync({ id: row.id });
      } catch (error) {
        patchCancel({
          submitting: false,
          error: wireOutErrorCopy("cancel_wire_out", error),
        });
        return;
      }
      setLastResult({ kind: "cancelled", id: row.id, lp: chain.lp });
      token.current += 1;
      setCancel(null);
    } catch (error) {
      if (mine !== token.current) return;
      patchCancel({
        submitting: false,
        error: wireOutErrorCopy("cancel_wire_out", error),
      });
    }
  }

  const error = cashBook.error
    ? cashBookError(cashBook.error, chainLabel)
    : null;
  const state: WireOutSectionState = !stellar
    ? "unsupported"
    : cashBook.isPending
      ? "loading"
      : cashBook.isError && !cashBook.data
        ? "error"
        : rows.length === 0
          ? "empty"
          : "ready";

  return {
    chainLabel,
    kind,
    state,
    unsupportedReason: `Bank wire-outs on ${chainLabel} are not available in the Trustee app yet.`,
    emptyMessage: `No bank wire-outs on ${chainLabel}.`,
    error: state === "error" ? error : null,
    refresh: () => void cashBook.refetch(),
    rows,
    actionReason,
    isBankAccountOpen: (id: number) => expandedBankIds.has(id),
    toggleBankAccount,
    minterMismatch,
    lastResult,
    dismissResult: () => setLastResult(null),
    settle,
    openSettle,
    closeSettle,
    setAmountInput,
    setValueDateInput,
    setReference,
    confirmSettle,
    cancel,
    openCancel,
    closeCancel,
    confirmCancel,
    busy,
  };
}

export type WireOutsSection = ReturnType<typeof useWireOutsSection>;
