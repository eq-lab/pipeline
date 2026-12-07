// Stellar deposit routing through the Fordefi stand-in on the local network: clear to wallet 1, flagged to wallet 2, a transfer aborted after pending; see docs/e2e.md "Deposit routing journeys".

import { stellarSubject } from "../fakes";
import { PORTS } from "../lib/env";
import { STELLAR_CHAIN_ID } from "../lib/guard";
import { addr, classic, friendbot, i128, invoke, Keypair, pay, read, stackKey, trust } from "../lib/stellar";
import { ONE, sumsubGreen, world, type World } from "../lib/stellar-world";
import { routingJourney } from "./routing";

let w: World;

export default routingJourney({
  chain: "stellar",
  id: STELLAR_CHAIN_ID,
  amount: 100n * ONE,
  failure: "aborted",
  setup: async (tag, recorded) => (w = await world(tag, recorded)).env,
  balance: (holder) => read<bigint>(w.lp.publicKey(), w.env.VITE_STELLAR_USDC_ID, "balance", [addr(holder)]),
  async deposit(kind, amount) {
    const kp = kind === "flagged" ? stellarSubject("kytFlagged") : Keypair.random();
    if ((await fetch(`http://localhost:${PORTS.stellar}/accounts/${kp.publicKey()}`)).status === 404) {
      await friendbot(kp.publicKey());
      // The relayer authorizes a KYC-green depositor on PLUSD, which needs the trustline.
      await classic(kp, [trust(w.usdc), trust(w.plusd)]);
    }
    await classic(stackKey(w.tag, "usdc-issuer"), [pay(kp.publicKey(), w.usdc, amount)]);
    const id = (await invoke(kp, w.env.VITE_STELLAR_DEPOSIT_MANAGER_ID, "request_deposit", [addr(kp.publicKey()), i128(amount)])) as bigint;
    if (kind === "clear") await sumsubGreen(w.env, STELLAR_CHAIN_ID, kp.publicKey());
    return { id, wallet: kp.publicKey() };
  },
});
