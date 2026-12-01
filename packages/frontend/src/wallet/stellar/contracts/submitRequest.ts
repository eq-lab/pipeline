/**
 * Rebuild-and-resign loop for counter-keyed Soroban requests (#2330).
 * spec: GitHub issue #2330
 */

import { REQUEST_QUEUE_BUSY_MESSAGE } from "@/utils/userError";
import { MAX_REQUEST_ATTEMPTS, builtRequestId } from "./requestFootprint";

export interface RequestOutcome {
  hash: string;
  failed: boolean;
  returnValue?: unknown;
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
