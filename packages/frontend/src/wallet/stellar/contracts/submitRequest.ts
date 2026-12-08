/**
 * Rebuild-and-resign loop for counter-keyed Soroban requests (#2330).
 * spec: GitHub issue #2330
 */

import { rpc as SorobanRpc, type Transaction } from "@stellar/stellar-sdk";
import { REQUEST_QUEUE_BUSY_MESSAGE } from "@/utils/userError";
import { MAX_REQUEST_ATTEMPTS, builtRequestId } from "./requestFootprint";

export interface RequestOutcome {
  hash: string;
  failed: boolean;
  returnValue?: unknown;
}

const FALLBACK_POLL_SECONDS = 60;

export async function pollUntilFinal(
  server: SorobanRpc.Server,
  hash: string,
  tx: Transaction,
): Promise<SorobanRpc.Api.GetTransactionResponse> {
  // A tx without a maxTime timebound still gets a fixed deadline.
  const maxTime =
    Number(tx.timeBounds?.maxTime ?? 0) ||
    Math.floor(Date.now() / 1000) + FALLBACK_POLL_SECONDS;
  for (;;) {
    const polled = await server.pollTransaction(hash);
    if (polled.status !== SorobanRpc.Api.GetTransactionStatus.NOT_FOUND) {
      return polled;
    }
    if (Date.now() / 1000 > maxTime + 10) {
      throw new Error(
        `Transaction ${hash} was not included before it expired.`,
      );
    }
  }
}

export async function submitRequestWithRetry<T extends RequestOutcome>(opts: {
  contractId: string;
  build: () => Promise<string>;
  signAndSend: (txXdr: string) => Promise<T>;
  failure: (outcome: T) => Error;
  onRetry: () => void;
}): Promise<T> {
  let txXdr = await opts.build();
  for (let attempt = 1; ; attempt++) {
    const outcome = await opts.signAndSend(txXdr);
    if (!outcome.failed) return outcome;

    let next: string;
    try {
      next = await opts.build();
    } catch {
      throw opts.failure(outcome);
    }
    const before = builtRequestId(txXdr, opts.contractId);
    const after = builtRequestId(next, opts.contractId);
    if (before === undefined || after === undefined || after <= before) {
      throw opts.failure(outcome);
    }
    if (attempt >= MAX_REQUEST_ATTEMPTS) {
      throw new Error(REQUEST_QUEUE_BUSY_MESSAGE);
    }
    opts.onRetry();
    txXdr = next;
  }
}
