// spec: docs/frontend/trustee-flows.md#repayment-recovery-1711
import { useQuery } from "@tanstack/react-query";
import {
  readCanCall,
  readIsRepaymentReversed,
  readMinterRepayment,
  readNextRepaymentId,
  readRepaymentData,
  readReverseRepaySchedule,
  reverseRepayRefHash,
  type CanCall,
  type MinterRepayment,
  type OperationSchedule,
  type RepaymentInput,
} from "@pipeline/wallet-connect";
import { ENV } from "@/lib/env";
import { isStellarTarget } from "@/lib/targetChains";

export interface RecoveryRow {
  repaymentId: number;
  repayment: RepaymentInput;
  minter: MinterRepayment;
  reversed: boolean;
}

export interface ReverseRepayAccess {
  canCall: CanCall;
  schedule: OperationSchedule | null;
}

const NOT_CONFIGURED =
  "On-chain repayment recovery is not configured for this environment.";

function recoveryConfig() {
  const accessManagerId = ENV.STELLAR_LOAN_REGISTRY_EXECUTOR_ID;
  const minterId = ENV.STELLAR_YIELD_MINTER_ID;
  const registryId = ENV.STELLAR_LOAN_REGISTRY_ID;
  if (!accessManagerId || !minterId || !registryId) {
    throw new Error(NOT_CONFIGURED);
  }
  const rpc = {
    rpcUrl: ENV.STELLAR_RPC_URL,
    networkPassphrase: ENV.STELLAR_NETWORK_PASSPHRASE,
  };
  return { accessManagerId, minterId, registryId, rpc };
}

export function useRecoveryRepayments(
  chainId: number,
  loanId: number,
  enabled: boolean,
) {
  return useQuery<RecoveryRow[], Error>({
    queryKey: ["repayment-recovery", chainId, loanId],
    enabled: enabled && isStellarTarget(chainId) && Number.isInteger(loanId),
    staleTime: 15_000,
    refetchOnWindowFocus: true,
    retry: false,
    queryFn: async () => {
      const { registryId, minterId, rpc } = recoveryConfig();
      const next = await readNextRepaymentId({ registryId, loanId, ...rpc });
      return Promise.all(
        Array.from({ length: next }, async (_, repaymentId) => {
          const ids = { loanId, repaymentId, ...rpc };
          const [repayment, reversed, minter] = await Promise.all([
            readRepaymentData({ registryId, ...ids }),
            readIsRepaymentReversed({ registryId, ...ids }),
            readMinterRepayment({ minterId, ...ids }),
          ]);
          return { repaymentId, repayment, minter, reversed };
        }),
      );
    },
  });
}

export function useReverseRepayAccess(
  chainId: number,
  loanId: number,
  repaymentId: number | null,
  vault: string | undefined,
) {
  return useQuery<ReverseRepayAccess, Error>({
    queryKey: [
      "repayment-recovery-access",
      chainId,
      vault,
      loanId,
      repaymentId,
    ],
    enabled: isStellarTarget(chainId) && !!vault && repaymentId !== null,
    staleTime: 5_000,
    retry: false,
    queryFn: async () => {
      const { accessManagerId, minterId, rpc } = recoveryConfig();
      const caller = vault!;
      const canCall = await readCanCall({
        accessManagerId,
        caller,
        target: minterId,
        fn: "reverse_repay",
        ...rpc,
      });
      if (canCall.immediate || canCall.delay === 0) {
        return { canCall, schedule: null };
      }
      const ids = { loanId, repaymentId: repaymentId! };
      const refHash = await reverseRepayRefHash({ minterId, ...ids });
      const schedule = await readReverseRepaySchedule({
        accessManagerId,
        minterId,
        caller,
        refHash,
        ...ids,
        ...rpc,
      });
      return { canCall, schedule };
    },
  });
}
