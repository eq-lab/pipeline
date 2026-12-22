// spec: docs/frontend/trustee-flows.md#default-loans-3030
import { afterEach, describe, expect, it, vi } from "vitest";
import React from "react";
import { act, renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

const { apiFetch, financials } = vi.hoisted(() => ({
  apiFetch: vi.fn(),
  financials: {
    data: { onchain_status: "Default", offtaker_outstanding: "8.000000" },
  },
}));
vi.mock("@/api/client", () => ({ apiFetch }));
vi.mock("@/api/useLoanBook", () => ({
  useLoanBook: () => ({ data: undefined, isLoading: false, error: null }),
}));
vi.mock("@/api/useLoanFinancials", () => ({
  useLoanFinancials: () => financials,
}));
vi.mock("@/api/useCashReporterAccess", () => ({
  useCashReporterAccess: () => ({ reason: null }),
}));

import { useRecordRepayment } from "./-record-repayment";

function serve(limit: string) {
  apiFetch.mockResolvedValue({
    senior_principal_returned: "0",
    senior_coupon_net: "0",
    management_fee: "0",
    performance_fee: "0",
    oet_allocation: "0",
    default_max_amount: limit,
  });
}

function openPage() {
  const client = new QueryClient();
  const wrapper = ({ children }: { children: React.ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  return () =>
    renderHook(() => useRecordRepayment(99_000_001, "2"), { wrapper });
}

afterEach(() => {
  apiFetch.mockReset();
});

describe("useRecordRepayment — Default limit (#3030)", () => {
  it("prefills the new limit when the page is reopened after a partial recovery", async () => {
    const open = openPage();

    serve("10000140");
    const first = open();
    await waitFor(() =>
      expect(first.result.current.amountInput).toBe("1.000014"),
    );
    first.unmount();
    await new Promise((resolve) => setTimeout(resolve, 20));

    serve("5000140");
    const second = open();
    await waitFor(() => expect(second.result.current.amountInput).not.toBe(""));
    expect(second.result.current.amountInput).toBe("0.500014");
  });

  it("does not treat the limit request as a preview of the empty amount", async () => {
    serve("0");
    const { result } = openPage()();
    await waitFor(() => expect(apiFetch).toHaveBeenCalled());
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(result.current.waterfall.ready).toBe(false);
    expect(result.current.waterfall.rows).toEqual([]);
  });

  it("records the prefilled limit, then the lowered amount, with the split served for each", async () => {
    apiFetch.mockImplementation((url: string) => {
      const amount = BigInt(/[?&]amount=(\d+)/.exec(url)![1]!);
      const principal = amount < 10_000_000n ? amount : 10_000_000n;
      return Promise.resolve({
        senior_principal_returned: principal.toString(),
        senior_coupon_net: (amount - principal).toString(),
        management_fee: "0",
        performance_fee: "0",
        oet_allocation: "0",
        default_max_amount: "10000140",
      });
    });
    const repayment = (
      received: string,
      principal: string,
      coupon: string,
    ) => ({
      offtaker_received: received,
      senior_principal_repaid: principal,
      senior_interest: coupon,
      equity_distributed: "0",
      mgmt_fee: "0",
      perf_fee: "0",
      oet_alloc: "0",
    });

    const { result } = openPage()();
    await waitFor(() =>
      expect(result.current.recordPaymentInput).toEqual(
        repayment("10000140", "10000000", "140"),
      ),
    );

    act(() => result.current.onAmountChange("0.5"));
    expect(result.current.recordPaymentInput).toBeNull();
    await waitFor(() =>
      expect(result.current.recordPaymentInput).toEqual(
        repayment("5000000", "5000000", "0"),
      ),
    );
  });
});
