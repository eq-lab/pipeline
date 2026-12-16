/** Submit-once handling of wallet-signed Stellar txs (#2746). spec: GitHub issue #2746 */
import { rpc as SorobanRpc, type Transaction } from "@stellar/stellar-sdk";

/**
 * Wallet module ids (Stellar Wallets Kit `productId`) that push the signed tx
 * to the network themselves: the Fordefi extension broadcasts once its quorum
 * signs, so the frontend must not submit the same tx again, only poll by hash.
 */
const SELF_BROADCASTING_WALLET_IDS: ReadonlySet<string> = new Set(["fordefi"]);

// Registered by ../config (the only kit importer), so this module stays
// free of the kit and its wallet modules.
let selectedWalletId: () => string | undefined = () => undefined;

export function setSelectedStellarWalletIdSource(
  source: () => string | undefined,
): void {
  selectedWalletId = source;
}

/** True when the selected wallet broadcasts signed txs by itself. */
export function selectedStellarWalletBroadcasts(): boolean {
  const id = selectedWalletId();
  return id !== undefined && SELF_BROADCASTING_WALLET_IDS.has(id);
}

// Send rejections that rule out inclusion (#2748). Core checks the sequence
// number before these, so a resend of a tx already in gets txBadSeq instead.
const REJECTED_FOR_GOOD: ReadonlySet<string> = new Set([
  "txMalformed",
  "txBadAuth",
  "txBadAuthExtra",
  "txInsufficientBalance",
]);

const FALLBACK_POLL_SECONDS = 60;
const POLL_RETRY_DELAY_MS = 2_000;

export interface SubmitSignedOptions {
  /** Pause after a poll request that threw before polling again. */
  retryDelayMs?: number;
}

/**
 * Submit a wallet-signed tx at most once and wait for it by hash.
 * A send result or send error is not trusted: the tx may still land (the
 * wallet pushed it too, or the RPC answered badly), so the polled status
 * decides, except for a send rejection that rules out inclusion. Polls until
 * SUCCESS, a definite failure, or the tx's validity window (#2609) ends.
 */
export async function submitSigned(
  server: SorobanRpc.Server,
  signedTx: Transaction,
  label: string,
  opts: SubmitSignedOptions = {},
): Promise<{
  hash: string;
  finalResult: SorobanRpc.Api.GetSuccessfulTransactionResponse;
}> {
  const retryDelayMs = opts.retryDelayMs ?? POLL_RETRY_DELAY_MS;
  // A wallet that broadcasts by itself is the only submitter. Otherwise the
  // frontend is, and it resends the same signed tx after every round that
  // did not find it: a TRY_AGAIN_LATER, a send that never reached the RPC,
  // or a tx dropped from the queue would otherwise never land. A resend
  // cannot double-apply (same hash and sequence); a duplicate answer is
  // ignored like any other send result.
  const frontendSubmits = !selectedStellarWalletBroadcasts();
  const send = async (): Promise<string | undefined> => {
    let sent: SorobanRpc.Api.SendTransactionResponse;
    try {
      sent = await server.sendTransaction(signedTx);
    } catch {
      // Not trusted either way: only the polled status decides.
      return undefined;
    }
    const code =
      sent.status === "ERROR"
        ? sent.errorResult?.result().switch().name
        : undefined;
    if (code && REJECTED_FOR_GOOD.has(code)) {
      throw new Error(`${label}: transaction ${sent.hash} rejected: ${code}`);
    }
    return sent.hash;
  };
  const hash =
    (frontendSubmits ? await send() : undefined) ||
    signedTx.hash().toString("hex");
  const maxTime =
    Number(signedTx.timeBounds?.maxTime ?? 0) ||
    Math.floor(Date.now() / 1000) + FALLBACK_POLL_SECONDS;
  for (;;) {
    let polled: SorobanRpc.Api.GetTransactionResponse | undefined;
    try {
      polled = await server.pollTransaction(hash);
    } catch {
      // A failed poll request says nothing about the tx: retry.
      polled = undefined;
    }
    if (polled?.status === SorobanRpc.Api.GetTransactionStatus.SUCCESS) {
      return { hash, finalResult: polled };
    }
    if (
      polled &&
      polled.status !== SorobanRpc.Api.GetTransactionStatus.NOT_FOUND
    ) {
      throw new Error(
        `${label}: transaction ${hash} failed with status ${polled.status}`,
      );
    }
    if (Date.now() / 1000 > maxTime + 10) {
      throw new Error(
        `${label}: transaction ${hash} was not included before it expired`,
      );
    }
    if (!polled) {
      await new Promise((resolve) => setTimeout(resolve, retryDelayMs));
    } else if (frontendSubmits) {
      await send();
    }
  }
}
