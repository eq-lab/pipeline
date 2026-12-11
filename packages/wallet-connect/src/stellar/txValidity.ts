/** Validity window of wallet-signed Stellar txs (#2609). spec: docs/frontend/trustee-flows.md */
import { rpc as SorobanRpc, type Transaction } from "@stellar/stellar-sdk";

export const DEFAULT_TX_VALIDITY_SECONDS = 259_200;

let validitySeconds = DEFAULT_TX_VALIDITY_SECONDS;

export function setStellarTxValiditySeconds(raw: unknown): void {
  const n = Number(raw);
  validitySeconds =
    raw !== "" && raw != null && Number.isInteger(n) && n > 0
      ? n
      : DEFAULT_TX_VALIDITY_SECONDS;
}

export function stellarTxValiditySeconds(): number {
  return validitySeconds;
}

export function assembleWithFeeMargin(
  tx: Transaction,
  sim: SorobanRpc.Api.SimulateTransactionSuccessResponse,
) {
  const minResourceFee = (
    (BigInt(sim.minResourceFee ?? 0) * 12n) /
    10n
  ).toString();
  return SorobanRpc.assembleTransaction(tx, { ...sim, minResourceFee });
}
