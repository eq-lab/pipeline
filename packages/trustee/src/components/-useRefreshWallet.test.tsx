// spec: docs/frontend/trustee-flows.md#trustee-sidebar-figma-node-41168855-aside
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { RefreshWalletButton } from "./ConnectWalletLink";
import { useRefreshWallet } from "./useRefreshWallet";
import { setActiveNetwork } from "@/lib/activeNetwork";

const mockOpen = vi.fn();
const mockEvmDisconnect = vi.fn();
let mockEvmConnected = true;

vi.mock("@pipeline/wallet-connect", () => ({
  useConnectModal: () => ({ open: mockOpen }),
  useStellarWallet: () => ({ isConnected: false, disconnect: vi.fn() }),
  useEvmWallet: () => ({
    isConnected: mockEvmConnected,
    address: mockEvmConnected ? "0xAbCd" : undefined,
    disconnect: mockEvmDisconnect,
  }),
}));

// Stands for the sidebar's account chip: it uses the hook and stays mounted.
function Chip() {
  useRefreshWallet();
  return null;
}

// Mirrors the no-role notice: its Refresh wallet link exists only while connected.
function Page({ connected }: { connected: boolean }) {
  return (
    <>
      <Chip />
      {connected && <RefreshWalletButton />}
    </>
  );
}

afterEach(() => {
  act(() => setActiveNetwork("stellar"));
  mockOpen.mockReset();
  mockEvmDisconnect.mockReset();
  mockEvmConnected = true;
});

describe("useRefreshWallet on EVM (#2997)", () => {
  it("the no-role notice's Refresh wallet still reopens the picker after the link unmounts on disconnect", () => {
    setActiveNetwork("evm");
    const { rerender } = render(<Page connected />);
    fireEvent.click(screen.getByRole("button", { name: "Refresh wallet" }));
    expect(mockEvmDisconnect).toHaveBeenCalledTimes(1);
    expect(mockOpen).not.toHaveBeenCalled();
    // the disconnect lands: the notice (and its link) goes away
    mockEvmConnected = false;
    rerender(<Page connected={false} />);
    expect(screen.queryByRole("button", { name: "Refresh wallet" })).toBeNull();
    expect(mockOpen).toHaveBeenCalledTimes(1);
  });
});
