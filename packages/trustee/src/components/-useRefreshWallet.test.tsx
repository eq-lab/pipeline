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

function Chip() {
  useRefreshWallet();
  return null;
}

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
    mockEvmConnected = false;
    rerender(<Page connected={false} />);
    expect(screen.queryByRole("button", { name: "Refresh wallet" })).toBeNull();
    expect(mockOpen).toHaveBeenCalledTimes(1);
  });
});
