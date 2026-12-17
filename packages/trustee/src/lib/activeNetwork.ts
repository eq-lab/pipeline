// spec: docs/frontend/trustee-flows.md#network-switch-2837
import { useSyncExternalStore } from "react";
import { ENV } from "@/lib/env";

export type ActiveNetwork = "stellar" | "evm";

const KEY = "pipeline.trustee.network";
const listeners = new Set<() => void>();

export function getActiveNetwork(): ActiveNetwork {
  if (ENV.EVM_DISABLED) return "stellar";
  return localStorage.getItem(KEY) === "evm" ? "evm" : "stellar";
}

export function setActiveNetwork(network: ActiveNetwork): void {
  localStorage.setItem(KEY, network);
  listeners.forEach((listener) => listener());
}

export function activeNetworkChainId(network: ActiveNetwork): number {
  return network === "evm" ? ENV.EVM_CHAIN_ID : ENV.STELLAR_CHAIN_ID;
}

export function subscribeActiveNetwork(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useActiveNetwork(): ActiveNetwork {
  return useSyncExternalStore(subscribeActiveNetwork, getActiveNetwork);
}

export function useActiveChainId(): number {
  return activeNetworkChainId(useActiveNetwork());
}
