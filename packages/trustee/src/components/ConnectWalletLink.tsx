// spec: docs/frontend/trustee-flows.md#wallet-on-demand
import { useConnectModal } from "@pipeline/wallet-connect";
import { useRefreshWallet } from "@/components/useRefreshWallet";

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

/** After a no-role notice that names the connected wallet (#2778): connects again and picks up the vault now selected. */
export function RefreshWalletButton() {
  const refreshWallet = useRefreshWallet();
  return (
    <button
      type="button"
      onClick={refreshWallet}
      className="cursor-pointer bg-transparent p-0 underline"
      data-testid="refresh-wallet-button"
    >
      Refresh wallet
    </button>
  );
}

/** True for a no-role notice that ends with "Connected wallet: G….". */
export function namesConnectedWallet(text: string | null | undefined) {
  return !!text && text.includes(" Connected wallet: ");
}

/** The link after a disabled-action reason: Connect wallet when it asks to connect, Refresh wallet when it names the connected wallet. */
export function ConnectWalletLinkFor({
  reason,
}: {
  reason: string | null | undefined;
}) {
  if (namesConnectedWallet(reason)) {
    return (
      <>
        {" "}
        <RefreshWalletButton />
      </>
    );
  }
  if (!isConnectWalletReason(reason)) return null;
  return (
    <>
      {" "}
      <ConnectWalletLink />
    </>
  );
}
