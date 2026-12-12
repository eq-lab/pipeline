// spec: docs/frontend/trustee-flows.md#wallet-on-demand
import { useConnectModal } from "@pipeline/wallet-connect";

/** Next to a "connect a wallet" note: a disabled action never fires the mutation that opens the modal. */
export function ConnectWalletLink() {
  const { open } = useConnectModal();
  return (
    <button
      type="button"
      onClick={open}
      className="cursor-pointer bg-transparent p-0 underline"
      data-testid="connect-wallet-link"
    >
      Connect wallet
    </button>
  );
}

const CONNECT_WALLET_REASON = /^Connect (your|a) [\w ]*wallet\b/;

/** True for a disabled-action reason that asks to connect a wallet ("Connect your trustee wallet to …"). */
export function isConnectWalletReason(reason: string | null | undefined) {
  return !!reason && CONNECT_WALLET_REASON.test(reason);
}

/** The link after a disabled-action reason, only when that reason asks to connect a wallet. */
export function ConnectWalletLinkFor({
  reason,
}: {
  reason: string | null | undefined;
}) {
  if (!isConnectWalletReason(reason)) return null;
  return (
    <>
      {" "}
      <ConnectWalletLink />
    </>
  );
}
