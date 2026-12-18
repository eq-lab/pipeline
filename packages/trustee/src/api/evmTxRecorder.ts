// spec: GitHub issue #2915 — every trustee EVM write is recorded by the API before the wallet opens (fail closed).
import type { EvmTxRecorder } from "@pipeline/wallet-connect";
import { apiFetch } from "@/api/client";

const post = (body: unknown): RequestInit => ({
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify(body),
});

export const apiEvmTxRecorder: EvmTxRecorder = {
  record: async ({ chainId, vault, target, calldata, value }) => {
    const { pending, record } = await apiFetch<{
      pending: boolean;
      record: { record_id: string };
    }>(
      "/v1/trustee-evm-transactions",
      post({
        chain_id: chainId,
        vault_address: vault,
        target,
        calldata,
        value,
      }),
    );
    return { pending, recordId: record.record_id };
  },
  reportHash: (recordId, hash) =>
    apiFetch(`/v1/trustee-evm-transactions/${recordId}/hash`, post({ hash })),
  abandon: (recordId) =>
    apiFetch(`/v1/trustee-evm-transactions/${recordId}/abandon`, {
      method: "POST",
    }),
};
