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
