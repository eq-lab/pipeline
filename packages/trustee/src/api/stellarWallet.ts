// spec: GitHub issue #2845 — the only trustee entry to the Stellar wallet; signing records the transaction first.
import { useMemo } from "react";
// eslint-disable-next-line no-restricted-imports
import { useStellarWallet as useRawStellarWallet } from "@pipeline/wallet-connect";
import {
  recordThenSign,
  type TxRecorder,
} from "@pipeline/wallet-connect/record-then-sign";
import { apiFetch } from "@/api/client";
import { ENV } from "@/lib/env";

const json = (body: unknown): RequestInit => ({
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify(body),
});

export const apiTxRecorder: TxRecorder = {
  record: async (xdr) =>
    (
      await apiFetch<{ hash: string }>(
        "/v1/trustee-transactions",
        json({ chain_id: ENV.STELLAR_CHAIN_ID, xdr }),
      )
    ).hash,
  pendingXdrs: async () =>
    (
      await apiFetch<{ items: { unsigned_xdr: string }[] }>(
        "/v1/trustee-transactions?status=not_on_chain&limit=200",
      )
    ).items.map((t) => t.unsigned_xdr),
  confirm: (message) => window.confirm(message),
  reportSignedHash: (hash, signedHash) =>
    apiFetch(
      `/v1/trustee-transactions/${ENV.STELLAR_CHAIN_ID}/${hash}/signed-hash`,
      json({ signed_hash: signedHash }),
    ),
};

export function useStellarWallet(): ReturnType<typeof useRawStellarWallet> {
  const wallet = useRawStellarWallet();
  const signTransaction = useMemo(
    () => recordThenSign(wallet.signTransaction, apiTxRecorder),
    [wallet.signTransaction],
  );
  return { ...wallet, signTransaction };
}
