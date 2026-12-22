// spec: docs/frontend/trustee-flows.md#risk-council-completed-actions
import { evmChainInfo } from "@pipeline/wallet-connect";
import { ENV } from "@/lib/env";
import { isStellarTarget } from "@/lib/targetChains";

const STELLAR_EXPLORER_NETWORKS: Readonly<Record<string, string>> = {
  "Public Global Stellar Network ; September 2015": "public",
  "Test SDF Network ; September 2015": "testnet",
};

export function txExplorerUrl(chainId: number, hash: string): string | null {
  if (isStellarTarget(chainId)) {
    const network = STELLAR_EXPLORER_NETWORKS[ENV.STELLAR_NETWORK_PASSPHRASE];
    return network === undefined
      ? null
      : `https://stellar.expert/explorer/${network}/tx/${hash}`;
  }
  const explorer = evmChainInfo(chainId).explorer;
  return explorer === undefined ? null : `${explorer.url}/tx/${hash}`;
}
