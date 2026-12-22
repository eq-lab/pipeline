import "./index.css";
import { StrictMode, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { createRouter, RouterProvider } from "@tanstack/react-router";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  setWalletConnectConfig,
  setStellarTxValiditySeconds,
  setStellarInclusionFeeConfig,
  EvmWalletProvider,
  StellarWalletProvider,
  ConnectModalProvider,
  setEvmAccessManager,
  setEvmTxRecorder,
} from "@pipeline/wallet-connect";
import { apiEvmTxRecorder } from "@/api/evmTxRecorder";
import { useActiveNetwork } from "@/lib/activeNetwork";
import { routeTree } from "./routeTree.gen";
import { ENV } from "@/lib/env";
import { AppErrorBoundary, AppErrorView } from "@/components/AppErrorBoundary";
import { ConnectWalletOnDemand } from "@/components/ConnectWalletOnDemand";
import { installGlobalErrorReporting } from "@/lib/diagnostics";
import { loadE2EFordefiEvm, loadE2EWallet } from "@/lib/e2eWallet";

// Must precede render (the wallet providers init their kits lazily on first
// render). spec: docs/frontend/trustee-flows.md#app-bootstrap--providers.
setWalletConnectConfig({
  evmChainId: ENV.EVM_CHAIN_ID,
  evmRpcUrl: ENV.EVM_RPC_URL,
  walletConnectProjectId: ENV.WALLETCONNECT_PROJECT_ID,
  stellarNetworkPassphrase: ENV.STELLAR_NETWORK_PASSPHRASE,
  appName: "Pipeline Trustee",
  appDescription: "Pipeline Trustee Admin Panel",
  extraWallets: ["fordefi"],
  wallets: "fordefi-only",
  evmEnabled: !ENV.EVM_DISABLED,
});
setStellarTxValiditySeconds(ENV.STELLAR_TX_VALIDITY_SECONDS);
setStellarInclusionFeeConfig({
  min: ENV.STELLAR_MIN_INCLUSION_FEE,
  margin: ENV.STELLAR_INCLUSION_FEE_MARGIN,
  cap: ENV.STELLAR_INCLUSION_FEE_CAP,
  fallback: ENV.STELLAR_INCLUSION_FEE_FALLBACK,
});
setEvmAccessManager(ENV.EVM_ACCESS_MANAGER_ADDRESS);
setEvmTxRecorder(apiEvmTxRecorder);
void loadE2EWallet();
void loadE2EFordefiEvm();

function ActiveNetworkConnectModalProvider({
  children,
}: {
  children: ReactNode;
}) {
  const network = useActiveNetwork();
  return (
    <ConnectModalProvider chain={network === "evm" ? "evm" : "soroban"}>
      {children}
    </ConnectModalProvider>
  );
}

// Module-level singleton so StrictMode's double-mount doesn't create two
// clients. spec: docs/frontend/trustee-flows.md#app-bootstrap--providers.
const queryClient = new QueryClient();

const router = createRouter({
  routeTree,
  defaultErrorComponent: AppErrorView,
});

installGlobalErrorReporting(router);

declare module "@tanstack/react-router" {
  interface Register {
    router: typeof router;
  }
}

const rootElement = document.getElementById("root");
if (!rootElement) throw new Error("Root element not found");

// Provider order/omissions:
// spec: docs/frontend/trustee-flows.md#app-bootstrap--providers.
createRoot(rootElement).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <EvmWalletProvider>
        <StellarWalletProvider>
          <ActiveNetworkConnectModalProvider>
            <ConnectWalletOnDemand />
            <AppErrorBoundary router={router}>
              <RouterProvider router={router} />
            </AppErrorBoundary>
          </ActiveNetworkConnectModalProvider>
        </StellarWalletProvider>
      </EvmWalletProvider>
    </QueryClientProvider>
  </StrictMode>,
);
