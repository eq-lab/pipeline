// spec: docs/frontend/trustee-flows.md#chain-first-approve-ordering-831
import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { encodeDrawLoanArgs, type DrawLoanArgs } from "@pipeline/wallet-connect";
import {
  DEAD_STATUSES,
  scheduledReadyAt,
  sendCouncilCall,
  sendForApproval,
  useInFlightActions,
  useLatestAction,
  useScheduledActions,
  type InFlightAction,
  type SentOrHash,
  type TrusteeAction,
} from "./useTrusteeActions";

export type DrawPhase =
  | { kind: "in-fordefi" }
  | { kind: "scheduled"; readyAt: number; remainingSec: number }
  | { kind: "ready"; remainingSec: 0 };

export function drawPhase(
  inFordefi: boolean,
  readyAt: number | undefined,
  nowSec: number,
): DrawPhase | null {
  if (inFordefi) return { kind: "in-fordefi" };
  if (!readyAt || readyAt <= 0) return null;
  return readyAt > nowSec
    ? { kind: "scheduled", readyAt, remainingSec: Math.ceil(readyAt - nowSec) }
    : { kind: "ready", remainingSec: 0 };
}

export function useDrawSchedule(
  chainId: number | null | undefined,
  metadataUri: string | null | undefined,
) {
  const queryClient = useQueryClient();
  const { data: scheduled } = useScheduledActions(chainId);
  const { data: active } = useInFlightActions(chainId);
  const mine = (a: InFlightAction) =>
    a.type === "draw_loan" &&
    a.chain_id === chainId &&
    metadataUri != null &&
    a.params.metadata_uri === metadataUri;
  const schedule = (scheduled ?? []).find(
    (a) => mine(a) && a.status === "done" && a.params.mode === "schedule",
  );
  const params = schedule
    ? Object.fromEntries(
        Object.entries(schedule.params).filter(([k]) => k !== "mode"),
      )
    : null;
  const { data: readyAt, error: readyError } = useQuery<number, Error>({
    queryKey: ["risk-council-schedule", "draw_loan", chainId, metadataUri],
    enabled: params !== null && chainId != null,
    refetchInterval: 15_000,
    retry: false,
    queryFn: () =>
      scheduledReadyAt("draw_loan", params!, chainId!, (p) =>
        encodeDrawLoanArgs(p as unknown as DrawLoanArgs),
      ),
  });
  const [now, setNow] = useState(() => Date.now() / 1000);
  const waiting = readyAt != null && readyAt > now;
  useEffect(() => {
    if (!waiting) return;
    const id = setInterval(() => setNow(Date.now() / 1000), 1000);
    return () => clearInterval(id);
  }, [waiting]);
  const execute = useMutation<{ hash: string; action: TrusteeAction }, Error>({
    mutationFn: () =>
      sendForApproval("draw_loan", { ...params, mode: "execute" }, chainId),
    onSuccess: () =>
      queryClient.invalidateQueries({ queryKey: ["trustee-actions"] }),
  });
  // The execute this page sent stays "in Fordefi" until it dies there (then
  // Execute is offered again) or the loan lands on chain.
  const sentExecute = useLatestAction(execute.data?.action);
  const inFordefi =
    (active ?? []).some(mine) ||
    (sentExecute != null && !DEAD_STATUSES.includes(sentExecute.status));
  // Executed on chain, waiting for the indexer to link the loan: no draw
  // state (not "in Fordefi", and not "ready" — that would offer Execute again).
  const executed = sentExecute?.status === "done";
  return {
    phase: executed ? null : drawPhase(inFordefi, readyAt, now),
    executed,
    execute: () => execute.mutate(),
    executing: execute.isPending,
    executeError: execute.error,
    // Set only while a done schedule exists but its ready time cannot be
    // read (RPC failure, no Risk Council vault, council not configured).
    readError: readyError,
  };
}

export interface UseDrawLoanInput {
  args: DrawLoanArgs;
  chainId: number | null | undefined;
}

export interface DrawLoanOutcome extends SentOrHash {
  loanId: number | null;
}

export interface UseDrawLoanResult {
  mutateAsync: (input: UseDrawLoanInput) => Promise<DrawLoanOutcome>;
  isPending: boolean;
  isSuccess: boolean;
  error: Error | null;
  mintedLoanId: number | null;
  data: DrawLoanOutcome | undefined;
  reset: () => void;
}

export function useDrawLoan(): UseDrawLoanResult {
  const queryClient = useQueryClient();
  const mutation = useMutation<DrawLoanOutcome, Error, UseDrawLoanInput>({
    onSuccess: () =>
      queryClient.invalidateQueries({ queryKey: ["trustee-actions"] }),
    mutationFn: async ({ args, chainId }) => ({
      ...(await sendCouncilCall(
        "draw_loan",
        { ...args },
        chainId,
        (p) => p.metadata_uri === args.metadata_uri,
        (p) => encodeDrawLoanArgs(p as unknown as DrawLoanArgs),
      )),
      loanId: null,
    }),
  });

  return {
    mutateAsync: mutation.mutateAsync,
    isPending: mutation.isPending,
    isSuccess: mutation.isSuccess,
    error: mutation.error,
    mintedLoanId: mutation.data?.loanId ?? null,
    data: mutation.data,
    reset: mutation.reset,
  };
}
