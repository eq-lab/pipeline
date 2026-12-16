/** Validity window of wallet-signed Stellar txs (#2609). spec: docs/frontend/trustee-flows.md */
import {
  rpc as SorobanRpc,
  SorobanDataBuilder,
  type Transaction,
} from "@stellar/stellar-sdk";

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

/**
 * Assembles like `rpc.assembleTransaction` but with a 20 % margin on the resource fee.
 * The SDK takes the fee from `transactionData.resourceFee` (not `minResourceFee`),
 * so the margin goes there.
 */
export function assembleWithFeeMargin(
  tx: Transaction,
  sim: SorobanRpc.Api.SimulateTransactionSuccessResponse,
) {
  // Module-level SDK mocks in the builder tests return a sim without transactionData.
  if (!sim.transactionData) return SorobanRpc.assembleTransaction(tx, sim);
  const data = new SorobanDataBuilder(sim.transactionData.build());
  const simulated = data.build().resourceFee().toBigInt();
  data.setResourceFee((simulated * 12n) / 10n);
  return SorobanRpc.assembleTransaction(tx, { ...sim, transactionData: data });
}
