// spec: docs/frontend/trustee-flows.md#trustee-sidebar-figma-node-41168855-aside
import { useEffect } from "react";
import { useConnectModal, useEvmWallet } from "@pipeline/wallet-connect";
import { useStellarWallet } from "@/api/stellarWallet";
import { useActiveNetwork } from "@/lib/activeNetwork";

// #2997: the EVM disconnect settles asynchronously, and a connect started
// before it lands is dropped — so on EVM the picker opens only once the wallet
// reads disconnected. The pending reopen lives at module scope, not in a ref:
// the no-role notice's Refresh wallet link unmounts as soon as the wallet is
// disconnected, so any mounted instance (the sidebar's account chip stays) has
// to be able to finish it.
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
