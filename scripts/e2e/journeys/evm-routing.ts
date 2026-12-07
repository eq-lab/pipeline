// EVM deposit routing through the Fordefi stand-in on anvil: clear to wallet 1, flagged to wallet 2, a 5xx on create left unknown; see docs/e2e.md "Deposit routing journeys".

import { toHex, type Address } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { INTERCEPTA } from "../fakes";
import { anvil, evmWorld, read, send, type EvmWorld } from "../lib/evm-world";
import { EVM_CHAIN_ID } from "../lib/guard";
import { sumsubGreen } from "../lib/stellar-world";
import { depositManagerAbi } from "../../../packages/frontend/src/wallet/evm/abis/depositManager";
import { erc20Abi } from "../../../packages/frontend/src/wallet/evm/abis/erc20";
import { routingJourney } from "./routing";

let w: EvmWorld;

export default routingJourney({
  chain: "evm",
  id: EVM_CHAIN_ID,
  amount: 1_000_000_000n,
  failure: "serverError",
  setup: async (tag, recorded) => (w = await evmWorld(tag, recorded)).env,
  balance: (holder) => read<bigint>(w.usdc, "balanceOf", [holder]),
  async deposit(kind, amount) {
    const from = (kind === "flagged" ? INTERCEPTA.routingFlagged : privateKeyToAccount(generatePrivateKey()).address) as Address;
    for (const [method, params] of [["anvil_impersonateAccount", [from]], ["anvil_setBalance", [from, toHex(10n ** 20n)]], ["anvil_dealERC20", [from, w.usdc, toHex(amount)]]] as const)
      await anvil.request({ method, params } as never);
    await send(from, w.usdc, erc20Abi, "approve", [w.dm, amount]);
    const id = await send<bigint>(from, w.dm, depositManagerAbi, "requestDeposit", [amount]);
    if (kind === "clear") await sumsubGreen(w.env, EVM_CHAIN_ID, from);
    return { id, wallet: from };
  },
});
