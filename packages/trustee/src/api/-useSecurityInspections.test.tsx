// spec: docs/frontend/trustee-flows.md#security-inspections-1857
import { describe, it, expect, beforeEach, vi } from "vitest";
import React from "react";
import { renderHook, act } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useRecordInspection } from "./useSecurityInspections";

const submitMock = vi.fn();

vi.mock("./useTrusteeActions", () => ({
  submitTrusteeAction: (...args: unknown[]) => submitMock(...args),
}));

vi.mock("@/lib/env", () => ({
  ENV: { STELLAR_CHAIN_ID: 99_000_001, EVM_CHAIN_ID: 560_048 },
}));

const STELLAR = 99_000_001;
const INSPECTION = {
  inspector: "GINSPECTOR",
  kind: "DraftSurvey" as const,
  inspectedAt: 1_798_675_200,
  region: "Santos",
  siteHash: "ab".repeat(32),
  quantity: "10",
  grade: "0",
  certificateHash: "cd".repeat(32),
  certificateNo: "C-1",
};
let queryClient: QueryClient;

function wrapper({ children }: { children: React.ReactNode }) {
  return (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  );
}

beforeEach(() => {
  queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  submitMock.mockReset();
  submitMock.mockResolvedValue({ id: "a1" });
});

describe("useRecordInspection", () => {
  it("submits a trustee action", async () => {
    const { result } = renderHook(() => useRecordInspection(), { wrapper });
    await act(async () => {
      await result.current.mutateAsync({
        chainId: STELLAR,
        recordId: 7,
        inspection: INSPECTION,
      });
    });
    expect(submitMock).toHaveBeenCalledWith(
      expect.objectContaining({
        chain_id: STELLAR,
        type: "record_inspection",
        params: expect.objectContaining({ record_id: 7 }),
      }),
    );
  });

  it("refuses an EVM loan before sending", async () => {
    const { result } = renderHook(() => useRecordInspection(), { wrapper });
    await act(async () => {
      await expect(
        result.current.mutateAsync({
          chainId: 560_048,
          recordId: 7,
          inspection: INSPECTION,
        }),
      ).rejects.toThrow(/Stellar only/);
    });
    expect(submitMock).not.toHaveBeenCalled();
  });
});
