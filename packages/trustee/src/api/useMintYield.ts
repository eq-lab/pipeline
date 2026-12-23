// spec: docs/frontend/trustee-flows.md#bank-income-tab-1762
import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  mintEvmYield,
  readEvmYieldWallets,
  useEvmWallet,
  type EvmYieldBooking,
  type RepayStage,
} from "@pipeline/wallet-connect";
import { ENV } from "@/lib/env";
import { evmPreflight } from "@/lib/evmPreflight";

export function useMintYield(chainId: number, enabled: boolean) {
  const wallet = useEvmWallet();
  const queryClient = useQueryClient();
  const [stage, setStage] = useState<RepayStage | null>(null);
  const minter = ENV.EVM_MINTER_ADDRESS;

  const wallets = useQuery({
    queryKey: ["yield-wallets", minter],
    enabled: enabled && !!minter,
    refetchInterval: 15_000,
    queryFn: () => readEvmYieldWallets({ minter }),
  });

  const mutation = useMutation<EvmYieldBooking, Error, string>({
    mutationFn: async (amountRaw) => {
      setStage(null);
      const preflight = evmPreflight({
        chainId,
        wallet: { kind: "evm", ...wallet },
        config: minter,
        notConfigured:
          "On-chain bank income booking is not configured for this environment.",
      });
      return mintEvmYield({
        minter: preflight.config,
        caller: preflight.caller,
        chainId: preflight.chainId,
        amountRaw,
        onStageChange: setStage,
      });
    },
    onSettled: () => setStage(null),
    onSuccess: () => {
      for (const queryKey of ["yield-wallets", "capital-allocation"]) {
        void queryClient.invalidateQueries({ queryKey: [queryKey] });
      }
    },
  });

  return {
    connected: wallet.isConnected && !!wallet.address,
    wallets,
    mutateAsync: mutation.mutateAsync,
    isPending: mutation.isPending,
    error: mutation.error,
    stage,
    reset: mutation.reset,
  };
}
