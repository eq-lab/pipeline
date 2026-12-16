// spec: docs/frontend/trustee-flows.md#trustee-sidebar-figma-node-41168855-aside
import { useConnectModal } from "@pipeline/wallet-connect";
import { useStellarWallet } from "@/api/stellarWallet";

export function useRefreshWallet() {
  const stellar = useStellarWallet();
  const { open } = useConnectModal();
  return () => {
    if (stellar.isConnected) stellar.disconnect();
    open();
  };
}
