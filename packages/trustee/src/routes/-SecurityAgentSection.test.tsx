// spec: docs/frontend/trustee-flows.md#security-agent-actions
import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

const mocks = vi.hoisted(() => ({ callAgent: vi.fn() }));

vi.mock("@pipeline/wallet-connect", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  callSecurityAgent: mocks.callAgent,
  useStellarWallet: () => ({
    address: "GCALLER",
    isConnected: true,
    signTransaction: vi.fn(),
  }),
  useEvmWallet: () => ({ address: undefined, isConnected: false }),
  useConnectModal: () => ({ open: vi.fn() }),
}));
vi.mock("@/api/useSecurityMarks", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useSecurityRegistryAccess: () => ({ data: { immediate: true, delay: 0 } }),
}));
vi.mock("@/lib/env", () => ({
  ENV: {
    STELLAR_CHAIN_ID: 99_000_001,
    EVM_CHAIN_ID: 560_048,
    STELLAR_SECURITY_REGISTRY_ID: "CSEC",
  },
}));

import { SecurityAgentSection } from "./-SecurityAgentSection";

const HASH = "ab".repeat(32);

describe("SecurityAgentSection", () => {
  it("shows the idle button label and the done message after a successful register", async () => {
    mocks.callAgent.mockImplementation(
      async (p: { onStageChange: (s: string) => void }) => {
        p.onStageChange("awaiting-signature");
        p.onStageChange("submitting");
        p.onStageChange("confirming");
        return { hash: "TXHASH", recordId: 1 };
      },
    );
    render(
      <QueryClientProvider client={new QueryClient()}>
        <SecurityAgentSection chainId={99_000_001} loanId={0} />
      </QueryClientProvider>,
    );
    const type = (testId: string, value: string) =>
      fireEvent.change(screen.getByTestId(testId), { target: { value } });
    type("agent-commodity", "Copper");
    type("agent-quantity", "10");
    type("agent-region", "Chile");
    type("agent-control-reference", "WH-1");
    type("agent-site-hash", HASH);
    type("agent-release-condition", HASH);
    type("agent-register-doc-hash", HASH);

    fireEvent.click(screen.getByTestId("agent-submit"));

    await waitFor(() =>
      expect(screen.getByTestId("agent-result").textContent).toContain(
        "Done. Transaction TXHASH. Record #1",
      ),
    );
    expect(screen.getByTestId("agent-submit").textContent).toBe(
      "Register a record",
    );
  });
});
