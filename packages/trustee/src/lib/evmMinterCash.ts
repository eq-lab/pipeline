// spec: docs/frontend/trustee-flows.md#arbitrum-one-cash-actions-2840
import {
  evmMinterCashSelector,
  executeEvmMinterCash,
  readEvmCanCall,
  type CanCall,
  type EvmMinterCashCall,
  type EvmMinterCashFn,
  type RelayStage,
} from "@pipeline/wallet-connect";
import type { ChainWallet } from "@/lib/chainWallet";
import { ENV } from "@/lib/env";
import { evmPreflight } from "@/lib/evmPreflight";

function evmMinterCashConfig() {
  const accessManager = ENV.EVM_ACCESS_MANAGER_ADDRESS;
  const minter = ENV.EVM_MINTER_ADDRESS;
  return accessManager && minter ? { accessManager, minter } : null;
}

export function evmMinterCashConfigured(): boolean {
  return evmMinterCashConfig() !== null;
}

export function runEvmMinterCash(
  wallet: ChainWallet,
  call: EvmMinterCashCall,
  notConfigured: string,
  onStageChange?: (stage: RelayStage) => void,
): Promise<{ hash: string }> {
  const { config, caller, chainId } = evmPreflight({
    chainId: ENV.EVM_CHAIN_ID,
    wallet,
    config: evmMinterCashConfig(),
    notConfigured,
  });
  return executeEvmMinterCash({
    ...config,
    caller,
    chainId,
    call,
    onStageChange,
  });
}

export function readEvmMinterCashAccess(
  caller: string,
  fn: EvmMinterCashFn,
): Promise<CanCall> {
  return readEvmCanCall({
    accessManager: ENV.EVM_ACCESS_MANAGER_ADDRESS,
    caller,
    target: ENV.EVM_MINTER_ADDRESS,
    selector: evmMinterCashSelector(fn),
  });
}
