// Stellar request race: A's request built by the LP app's own builder is held while B lands k = 1..3 requests, then sent once; see docs/e2e.md "Stellar request race journey".

import { builtRequestId, SPARE_REQUEST_KEYS } from "../../../packages/frontend/src/wallet/stellar/contracts/requestFootprint";
import { PORTS } from "../lib/env";
import type { Journey } from "../lib/journey";
import { addr, classic, friendbot, i128, invoke, Keypair, pay, send, stackKey, trust } from "../lib/stellar";
import { ONE, passKyc, world, type World } from "../lib/stellar-world";
import { chrome } from "../lib/trustee-ui";
import { rejection } from "./risk-checks";
import { check, claimArgs, need, verdict, voucher } from "./stellar-lp";

const FUNDING = 200n * ONE;
const FIRST_DEPOSIT = 40n * ONE;

const KINDS = {
  deposit: { module: "depositManager", client: "DepositManagerClient", build: "buildRequestDeposit", fn: "request_deposit", contractVar: "VITE_STELLAR_DEPOSIT_MANAGER_ID", amount: 20n * ONE },
  withdrawal: { module: "withdrawalQueue", client: "WithdrawalQueueClient", build: "buildRequestWithdrawal", fn: "request_withdrawal", contractVar: "VITE_STELLAR_WITHDRAWAL_QUEUE_ID", amount: 5n * ONE },
} as const;
type Kind = keyof typeof KINDS;

interface Race {
  k: number;
  builtId: string;
  landedId: string | null;
  error: string | null;
}

let w: World;
let a: Keypair;
let b: Keypair;

async function whitelistedLender(): Promise<Keypair> {
  const lp = Keypair.random();
  const me = lp.publicKey();
  const manager = w.env.VITE_STELLAR_DEPOSIT_MANAGER_ID;
  await friendbot(me);
  await classic(lp, [trust(w.usdc), trust(w.plusd)]);
  await classic(stackKey(w.tag, "usdc-issuer"), [pay(me, w.usdc, FUNDING)]);
  const id = (await invoke(lp, manager, "request_deposit", [addr(me), i128(FIRST_DEPOSIT)])) as bigint;
  await passKyc({ ...w, lp }, {});
  await invoke(lp, manager, "claim_request", claimArgs(id, await voucher("deposits", id, me)));
  return lp;
}

async function races(kind: Kind): Promise<Race[]> {
  const { module, client, build, fn, contractVar, amount } = KINDS[kind];
  const contract = w.env[contractVar];
  const from = a.publicKey();
  const results: Race[] = [];
  const browser = await chrome();
  try {
    const page = await browser.newPage();
    await page.goto(`http://localhost:${PORTS.lp}`);
    for (let k = 1; k <= SPARE_REQUEST_KEYS; k++) {
      const built = await page.evaluate<string>(`import("/src/wallet/stellar/contracts/${module}.ts").then(async (m) => {
        const client = new m.${client}("${contract}");
        return client.${build}("${from}", ${amount}n, await client.server.getAccount("${from}"));
      })`);
      for (let i = 0; i < k; i++) await invoke(b, contract, fn, [addr(b.publicKey()), i128(amount)]);
      let landed: unknown;
      const error = await rejection(async () => (landed = await send(a, built, fn)));
      const id = Array.isArray(landed) ? landed[0] : landed;
      results.push({ k, builtId: String(builtRequestId(built, contract)), landedId: id === undefined ? null : String(id), error });
    }
  } finally {
    await browser.close();
  }
  return results;
}

const raceCheck = (kind: Kind) =>
  check(`stellar.race.${kind}`, `A ${kind} request built by the LP app lands on its first submit after 1 to ${SPARE_REQUEST_KEYS} competing requests`, (r) => {
    const done = need(r, `race.${kind}`) as Race[];
    const landed = (x: Race) => x.error === null && x.landedId === String(BigInt(x.builtId) + BigInt(x.k));
    return verdict(done.length === SPARE_REQUEST_KEYS && done.every(landed), JSON.stringify(done));
  });

const journey: Journey = {
  chain: "stellar",
  name: "race",
  steps: [
    {
      name: "two whitelisted accounts",
      run: async ({ tag, recorded }) => {
        w = await world(tag, recorded);
        a = await whitelistedLender();
        b = await whitelistedLender();
      },
    },
    { name: "deposit races", run: async ({ recorded }) => void (recorded["race.deposit"] = await races("deposit")) },
    { name: "withdrawal races", run: async ({ recorded }) => void (recorded["race.withdrawal"] = await races("withdrawal")) },
  ],
  checks: [raceCheck("deposit"), raceCheck("withdrawal")],
};

export default journey;
