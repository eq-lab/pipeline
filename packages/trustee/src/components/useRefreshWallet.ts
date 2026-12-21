// spec: docs/frontend/trustee-flows.md#trustee-sidebar-figma-node-41168855-aside
import { useEffect, useRef } from "react";
import { useConnectModal, useEvmWallet } from "@pipeline/wallet-connect";
import { useStellarWallet } from "@/api/stellarWallet";
import { useActiveNetwork } from "@/lib/activeNetwork";

export function useRefreshWallet() {
  const network = useActiveNetwork();
  const wallet = {
    stellar: useStellarWallet(),
    evm: useEvmWallet(),
  }[network];
  const { open } = useConnectModal();
  // #2997: the EVM disconnect settles asynchronously, and a connect started
  // before it lands is dropped — so on EVM open only once it reads disconnected.
  const reopen = useRef(false);
  useEffect(() => {
    if (reopen.current && !wallet.isConnected) {
      reopen.current = false;
      open();
    }
  }, [wallet.isConnected, open]);
  return () => {
    if (!wallet.isConnected) return open();
    if (network === "evm") reopen.current = true;
    wallet.disconnect();
    if (network !== "evm") open();
  };
}
