// spec: docs/frontend/trustee-flows.md#wallet-on-demand
import { useEffect } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useConnectModal } from "@pipeline/wallet-connect";
import { isWalletNotConnectedError } from "@/utils/userError";

export function ConnectWalletOnDemand() {
  const queryClient = useQueryClient();
  const { open } = useConnectModal();
  useEffect(
    () =>
      queryClient.getMutationCache().subscribe((event) => {
        if (
          event.type === "updated" &&
          event.action.type === "error" &&
          isWalletNotConnectedError(event.action.error)
        ) {
          open();
        }
      }),
    [queryClient, open],
  );
  return null;
}
