// spec: docs/frontend/trustee-flows.md#chain-first-approve-ordering-831
import { describe, it, expect, beforeEach, vi } from "vitest";
import React from "react";
import { renderHook, act, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useDrawSchedule } from "./useDrawLoan";

const m = vi.hoisted(() => ({
  sendForApproval: vi.fn(),
  scheduledReadyAt: vi.fn(),
  scheduled: [] as unknown[],
  active: [] as unknown[],
  latestStatus: null as string | null,
}));
vi.mock("./useTrusteeActions", () => ({
  DEAD_STATUSES: ["failed", "rejected", "expired"],
  sendCouncilCall: vi.fn(),
  sendForApproval: m.sendForApproval,
  scheduledReadyAt: m.scheduledReadyAt,
  useScheduledActions: () => ({ data: m.scheduled }),
  useInFlightActions: () => ({ data: m.active }),
  useLatestAction: (sent: { status: string } | null | undefined) =>
    sent == null
      ? null
      : m.latestStatus == null
        ? sent
        : { ...sent, status: m.latestStatus },
}));

const CHAIN = 1000;
const URI = "ipfs://meta";
const PARAMS = { metadata_uri: URI, economics: { borrower_ref: "ab" } };

function makeWrapper() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return function wrapper({ children }: { children: React.ReactNode }) {
    return (
      <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
    );
  };
}

beforeEach(() => {
  m.sendForApproval.mockReset();
  m.scheduledReadyAt.mockReset();
  m.scheduledReadyAt.mockResolvedValue(Date.now() / 1000 - 10);
  m.scheduled = [
    {
      id: "s1",
      chain_id: CHAIN,
      type: "draw_loan",
      status: "done",
      params: { ...PARAMS, mode: "schedule" },
    },
  ];
  m.active = [];
  m.latestStatus = null;
});

describe("useDrawSchedule", () => {
  it("executes another member's done schedule with its params and mode execute", async () => {
    m.sendForApproval.mockResolvedValue({
      hash: "",
      action: { id: "e1", status: "queued" },
    });
    const { result } = renderHook(() => useDrawSchedule(CHAIN, URI), {
      wrapper: makeWrapper(),
    });
    await waitFor(() => expect(result.current.phase?.kind).toBe("ready"));

    act(() => result.current.execute());
    await waitFor(() =>
      expect(result.current.phase?.kind).toBe("in-fordefi"),
    );
    expect(m.sendForApproval).toHaveBeenCalledWith(
      "draw_loan",
      { ...PARAMS, mode: "execute" },
      CHAIN,
    );
  });

  it("offers Execute again once the sent execute dies in Fordefi, with no reload", async () => {
    m.sendForApproval.mockResolvedValue({
      hash: "",
      action: { id: "e1", status: "queued" },
    });
    const { result, rerender } = renderHook(() => useDrawSchedule(CHAIN, URI), {
      wrapper: makeWrapper(),
    });
    await waitFor(() => expect(result.current.phase?.kind).toBe("ready"));
    act(() => result.current.execute());
    await waitFor(() =>
      expect(result.current.phase?.kind).toBe("in-fordefi"),
    );

    m.latestStatus = "rejected";
    rerender();
    expect(result.current.phase?.kind).toBe("ready");
  });

  it("shows no draw state once the sent execute is done (no Fordefi label, no second Execute)", async () => {
    m.sendForApproval.mockResolvedValue({
      hash: "",
      action: { id: "e1", status: "queued" },
    });
    const { result, rerender } = renderHook(() => useDrawSchedule(CHAIN, URI), {
      wrapper: makeWrapper(),
    });
    await waitFor(() => expect(result.current.phase?.kind).toBe("ready"));
    act(() => result.current.execute());
    await waitFor(() =>
      expect(result.current.phase?.kind).toBe("in-fordefi"),
    );

    m.latestStatus = "done";
    rerender();
    expect(result.current.phase).toBeNull();
    expect(result.current.executed).toBe(true);
  });

  it("surfaces a failed ready-time read as the error", async () => {
    m.scheduledReadyAt.mockRejectedValue(new Error("rpc down"));
    const { result } = renderHook(() => useDrawSchedule(CHAIN, URI), {
      wrapper: makeWrapper(),
    });
    await waitFor(() =>
      expect(result.current.readError?.message).toBe("rpc down"),
    );
    expect(result.current.phase).toBeNull();
  });

  it("ignores a schedule of another loan", async () => {
    const { result } = renderHook(
      () => useDrawSchedule(CHAIN, "ipfs://other"),
      { wrapper: makeWrapper() },
    );
    await Promise.resolve();
    expect(result.current.phase).toBeNull();
    expect(m.scheduledReadyAt).not.toHaveBeenCalled();
  });
});
