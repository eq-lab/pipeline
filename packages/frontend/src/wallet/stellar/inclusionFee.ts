// spec: docs/frontend/wallet-flows.md#stellar-inclusion-fee-2783
import { rpc } from "@stellar/stellar-sdk";
import { chooseInclusionFee } from "@pipeline/wallet-connect";
import { sorobanRpcUrl } from "./chain";

/** Inclusion fee bid for a classic (non-Soroban) write tx such as `changeTrust`, from the app's RPC fee stats. */
export function classicInclusionFee(): Promise<string> {
  const server = new rpc.Server(sorobanRpcUrl, {
    allowHttp: sorobanRpcUrl.startsWith("http://"),
  });
  return chooseInclusionFee(server, "classic");
}
