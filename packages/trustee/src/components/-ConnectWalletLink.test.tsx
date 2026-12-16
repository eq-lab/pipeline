// spec: docs/frontend/trustee-flows.md#trustee-sidebar-figma-node-41168855-aside
import { describe, it, expect, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { ConnectWalletLinkFor } from "./ConnectWalletLink";

const mockOpen = vi.fn();
const mockDisconnect = vi.fn();

vi.mock("@pipeline/wallet-connect", () => ({
  useConnectModal: () => ({ open: mockOpen }),
  useStellarWallet: () => ({ isConnected: true, disconnect: mockDisconnect }),
  useEvmWallet: () => ({ isConnected: false, disconnect: vi.fn() }),
}));

describe("ConnectWalletLinkFor — Refresh wallet (#2778)", () => {
  it("a notice naming the connected wallet gets a button that runs the shared handler", () => {
    render(
      <ConnectWalletLinkFor reason="Only the Risk Council can do this. Connected wallet: GABTY5…K7WX." />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Refresh wallet" }));
    expect(mockDisconnect).toHaveBeenCalledTimes(1);
    expect(mockOpen).toHaveBeenCalledTimes(1);
  });
});
