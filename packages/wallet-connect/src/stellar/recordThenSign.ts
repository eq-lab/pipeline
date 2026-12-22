// spec: GitHub issue #2845 — every trustee Stellar transaction is recorded by the API before the wallet signs it (fail closed).
import { TransactionBuilder, xdr as stellarXdr } from "@stellar/stellar-sdk";
import { getNetworkPassphrase } from "./chain";
import type { StellarWalletState } from "./useStellarWallet";

export type SignTransaction = StellarWalletState["signTransaction"];

export interface PendingRecord {
  hash: string;
  unsigned_xdr: string;
  function: string;
  args: Record<string, unknown>;
  target: { function: string; args: Record<string, unknown> } | null;
  created_at: string;
}

export interface TxRecorder {
  record(unsignedXdr: string): Promise<string>;
  reportSignedHash(hash: string, signedHash: string): Promise<unknown>;
  pendingRecords?(): Promise<PendingRecord[]>;
  confirm?(
    message: string,
    pending: PendingRecord[],
  ): boolean | Promise<boolean>;
}

export const PENDING_SAME_VAULT_WARNING =
  "Another transaction from this vault is still waiting for approvals. Fordefi may reorder them; this one may land under a different hash.";

export function describePending(p: PendingRecord): string {
  const call = p.target ?? p;
  const loan = call.args.loan_id;
  const loanText = loan == null ? "" : `, loan ${String(loan)}`;
  return `${call.function}${loanText}, created ${p.created_at}`;
}

const headOf = (xdr: string) => {
  try {
    const tx = stellarXdr.TransactionEnvelope.fromXDR(xdr, "base64").v1().tx();
    return {
      source: tx.sourceAccount().toXDR("base64"),
      seq: BigInt(tx.seqNum().toString()),
    };
  } catch {
    return null;
  }
};

export class TxNotRecordedError extends Error {
  constructor(reason: string) {
    super(
      `The transaction could not be recorded, so signing is blocked. ${reason}`,
    );
    this.name = "TxNotRecordedError";
  }
}

/** #2915: the EVM twin of `TxNotRecordedError`; the wallet never opened. */
export class EvmTxNotRecordedError extends Error {
  constructor(reason: string) {
    super(
      `The transaction could not be recorded, so the wallet was not opened. ${reason}`,
    );
    this.name = "EvmTxNotRecordedError";
  }
}

/** #2915: the same EVM call is still pending (on any device); nothing was sent. */
export class EvmTxPendingError extends Error {
  constructor(readonly recordId: string) {
    super(
      "The same call was sent to the wallet earlier and has not landed on chain yet. If nothing is waiting in Fordefi, abandon it on the Transactions page",
    );
    this.name = "EvmTxPendingError";
  }
}

export class SignedHashMismatchError extends Error {
  constructor(recorded: string, signed: string) {
    super(
      `The wallet signed a different transaction than the one recorded (recorded ${recorded}, signed ${signed}). This page did not submit it, but a wallet that broadcasts by itself may have; report this to the team.`,
    );
    this.name = "SignedHashMismatchError";
  }
}

const txHash = (xdr: string, passphrase: string) =>
  TransactionBuilder.fromXDR(xdr, passphrase).hash().toString("hex");

export function recordThenSign(
  sign: SignTransaction,
  recorder: TxRecorder,
): SignTransaction {
  return async (xdr, opts) => {
    if (!recorder) throw new TxNotRecordedError("No recorder is configured.");
    const passphrase = opts?.networkPassphrase ?? getNetworkPassphrase();
    const hash = txHash(xdr, passphrase);
    const head = headOf(xdr);
    const records = (await recorder.pendingRecords?.().catch(() => [])) ?? [];
    const pending = records.filter((p) => {
      const other = p.unsigned_xdr === xdr ? null : headOf(p.unsigned_xdr);
      return !!head && other?.source === head.source && other.seq >= head.seq;
    });
    if (
      pending.length > 0 &&
      recorder.confirm &&
      !(await recorder.confirm(PENDING_SAME_VAULT_WARNING, pending))
    ) {
      throw new Error("Signing cancelled.");
    }
    let recorded: string;
    try {
      recorded = await recorder.record(xdr);
    } catch (e) {
      throw new TxNotRecordedError(e instanceof Error ? e.message : String(e));
    }
    if (recorded?.toLowerCase() !== hash) {
      throw new TxNotRecordedError(
        `The API recorded hash ${recorded}, but this transaction hashes to ${hash}.`,
      );
    }
    const result = await sign(xdr, opts);
    const signedHash = txHash(result.signedTxXdr, passphrase);
    if (signedHash !== hash) {
      await recorder.reportSignedHash(hash, signedHash).catch(() => undefined);
      throw new SignedHashMismatchError(hash, signedHash);
    }
    return result;
  };
}
