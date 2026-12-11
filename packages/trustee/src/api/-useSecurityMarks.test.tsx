// spec: docs/frontend/trustee-flows.md#security-marks-1859
import { describe, it, expect, beforeEach, vi } from "vitest";
import React from "react";
import { renderHook, act } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  useCheckCoverage,
  useRecordExtensionConsent,
  useRevalue,
} from "./useSecurityMarks";

const submitMock = vi.fn();

vi.mock("./useTrusteeActions", () => ({
  submitTrusteeAction: (...args: unknown[]) => submitMock(...args),
}));
vi.mock("@/lib/env", () => ({
  ENV: { STELLAR_CHAIN_ID: 99_000_001, EVM_CHAIN_ID: 560_048 },
}));

const HASH = "ab".repeat(32);
const STELLAR = 99_000_001;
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

describe("useRevalue", () => {
  const input = {
    chainId: STELLAR,
    recordId: 7,
    valuePerUnit: "9600.0000000",
    benchmark: "LME_Cu",
    reportHash: HASH,
  };

  it("submits revalue as a trustee action and invalidates the security queries", async () => {
    const invalidate = vi.spyOn(queryClient, "invalidateQueries");
    const { result } = renderHook(() => useRevalue(), { wrapper });
    await act(async () => {
      await result.current.mutateAsync(input);
    });
    expect(submitMock).toHaveBeenCalledWith(
      expect.objectContaining({
        chain_id: STELLAR,
        type: "revalue",
        params: {
          record_id: 7,
          value_per_unit: "9600.0000000",
          benchmark: "LME_Cu",
          report_hash: HASH,
        },
      }),
    );
    const keys = invalidate.mock.calls.map((c) => c[0]?.queryKey?.[0]);
    expect(keys).toEqual(
      expect.arrayContaining(["loan-security", "loan-book", "audit-log"]),
    );
  });

  it("refuses an EVM loan before sending", async () => {
    const { result } = renderHook(() => useRevalue(), { wrapper });
    await act(async () => {
      await expect(
        result.current.mutateAsync({ ...input, chainId: 560_048 }),
      ).rejects.toThrow(/Stellar only/);
    });
    expect(submitMock).not.toHaveBeenCalled();
  });
});

describe("useCheckCoverage", () => {
  it("submits check_coverage with only the loan id", async () => {
    const { result } = renderHook(() => useCheckCoverage(), { wrapper });
    await act(async () => {
      await result.current.mutateAsync({ chainId: STELLAR, loanId: 4488 });
    });
    expect(submitMock).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "check_coverage",
        params: { loan_id: 4488 },
      }),
    );
  });
});

describe("useRecordExtensionConsent", () => {
  it("submits record_extension_consent with the u64 maturity", async () => {
    const { result } = renderHook(() => useRecordExtensionConsent(), {
      wrapper,
    });
    await act(async () => {
      await result.current.mutateAsync({
        chainId: STELLAR,
        loanId: 4488,
        newMaturity: 1798761600,
        consentHash: HASH,
      });
    });
    expect(submitMock).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "record_extension_consent",
        params: {
          loan_id: 4488,
          new_maturity: 1798761600,
          consent_hash: HASH,
        },
      }),
    );
  });
});
