/** Submit-once handling of wallet-signed Stellar txs (#2746). spec: GitHub issue #2746 */
import { rpc as SorobanRpc, type Transaction } from "@stellar/stellar-sdk";

const FALLBACK_POLL_SECONDS = 60;

export async function submitSigned(
  server: SorobanRpc.Server,
  signedTx: Transaction,
  label: string,
): Promise<{
  hash: string;
  finalResult: SorobanRpc.Api.GetSuccessfulTransactionResponse;
}> {
  let hash: string | undefined;
  try {
    hash = (await server.sendTransaction(signedTx)).hash;
  } catch {
    hash = undefined;
  }
  hash ||= signedTx.hash().toString("hex");
  const maxTime =
    Number(signedTx.timeBounds?.maxTime ?? 0) ||
    Math.floor(Date.now() / 1000) + FALLBACK_POLL_SECONDS;
  for (;;) {
    const polled = await server.pollTransaction(hash);
    if (polled.status === SorobanRpc.Api.GetTransactionStatus.SUCCESS) {
      return { hash, finalResult: polled };
    }
    if (polled.status !== SorobanRpc.Api.GetTransactionStatus.NOT_FOUND) {
      throw new Error(
        `${label}: transaction ${hash} failed with status ${polled.status}`,
      );
    }
    if (Date.now() / 1000 > maxTime + 10) {
      throw new Error(
        `${label}: transaction ${hash} was not included before it expired`,
      );
    }
  }
}
