// spec: docs/frontend/trustee-flows.md#trustee-sidebar-figma-node-41168855-aside
import {
  useConnectModal,
  useEvmWallet,
  useStellarWallet,
} from "@pipeline/wallet-connect";
import { useActiveNetwork } from "@/lib/activeNetwork";

export function useRefreshWallet() {
  const wallet = {
    stellar: useStellarWallet(),
    evm: useEvmWallet(),
  }[useActiveNetwork()];
  const { open } = useConnectModal();
  return () => {
    if (wallet.isConnected) wallet.disconnect();
    open();
  };
}
