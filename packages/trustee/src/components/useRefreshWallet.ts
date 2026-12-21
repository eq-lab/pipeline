// spec: docs/frontend/trustee-flows.md#trustee-sidebar-figma-node-41168855-aside
import { useEffect } from "react";
import { useConnectModal, useEvmWallet } from "@pipeline/wallet-connect";
import { useStellarWallet } from "@/api/stellarWallet";
import { useActiveNetwork } from "@/lib/activeNetwork";

let reopenPending = false;

export function useRefreshWallet() {
  const network = useActiveNetwork();
  const wallet = {
    stellar: useStellarWallet(),
    evm: useEvmWallet(),
  }[network];
  const { open } = useConnectModal();
  useEffect(() => {
    if (reopenPending && !wallet.isConnected) {
      reopenPending = false;
      open();
    }
  }, [wallet.isConnected, open]);
  return () => {
    if (!wallet.isConnected) return open();
    if (network === "evm") reopenPending = true;
    wallet.disconnect();
    if (network !== "evm") open();
  };
}
