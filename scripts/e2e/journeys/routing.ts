// Deposit routing journey shared by evm-routing.ts and stellar-routing.ts: clear, flagged and a scripted Fordefi failure; see docs/e2e.md "Deposit routing journeys".

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { FORDEFI } from "../lib/fordefi";
import type { Chain, Journey, Recorded } from "../lib/journey";
import { stackDir } from "../lib/stack";
import { http, psql, until } from "../lib/stellar-world";
import { check, need, verdict } from "./stellar-lp";

export interface RoutingChain {
  chain: Chain;
  id: string;
  amount: bigint;
  failure: keyof typeof FORDEFI.failures;
  setup(tag: string, recorded: Recorded): Promise<Record<string, string>>;
  deposit(kind: "clear" | "flagged", amount: bigint): Promise<{ id: bigint; wallet: string }>;
  balance(holder: string): Promise<bigint>;
}

type Row = { status: string; destination_kind: string; destination_address: string; amount: string; tx_hash: string | null; last_error: string | null };

export function routingJourney(c: RoutingChain): Journey {
  const p = `${c.chain}.routing`;
  let env: Record<string, string>;
  let tag: string;
  const wallets = () => ({
    vault: env[`CHAIN_${c.id}_FORDEFI_VAULT_ADDRESS`],
    clean: env[`CHAIN_${c.id}_DEPOSIT_ROUTING_CLEAN_WALLET`],
    flagged: env[`CHAIN_${c.id}_DEPOSIT_ROUTING_FLAGGED_WALLET`],
  });
  const balances = async () => Object.fromEntries(await Promise.all(Object.entries(wallets()).map(async ([k, a]) => [k, (await c.balance(a)).toString()])));
  const row = (id: bigint) =>
    JSON.parse(
      psql(tag, `SELECT COALESCE(json_agg(t), '[]') FROM (SELECT status, destination_kind, destination_address, amount::text, tx_hash, last_error FROM deposit_routings WHERE chain_id = ${c.id} AND request_id = ${id}) t;`),
    )[0] as Row | undefined;
  const untilRow = (id: bigint, done: string[]) => until(`routing row of request ${id} to be ${done.join(" or ")}`, async () => (done.includes(row(id)?.status ?? "") ? row(id) : undefined), 180_000);
  const voucher = (id: bigint, wallet: string) => http("GET", `/v1/deposits/${id}/voucher?wallet=${wallet}&chain_id=${c.id}`);

  const journey: Journey = {
    chain: c.chain,
    name: "routing",
    steps: [
      { name: "world", run: async (ctx) => void ((tag = ctx.tag), (env = await c.setup(ctx.tag, ctx.recorded))) },
      {
        name: "clear deposit: voucher after the routing completes",
        run: async ({ recorded }) => {
          const before = await balances();
          const { id, wallet } = await c.deposit("clear", c.amount);
          const polls: { voucher: number; reason: string | null; row: string | null }[] = [];
          await until(
            `the voucher of the routed deposit ${id}`,
            async () => {
              const v = await voucher(id, wallet);
              const seen = { voucher: v.status, reason: v.body?.reason ?? null, row: row(id)?.status ?? null };
              if (JSON.stringify(seen) !== JSON.stringify(polls.at(-1))) polls.push(seen);
              return v.status === 200 || undefined;
            },
            180_000,
          );
          recorded[`${p}.clear`] = { id: String(id), amount: String(c.amount), before, after: await balances(), polls, row: row(id) };
        },
      },
      {
        name: "flagged deposit: routed to wallet 2",
        run: async ({ recorded }) => {
          const before = await balances();
          const { id, wallet } = await c.deposit("flagged", c.amount);
          const routed = await untilRow(id, ["completed", "failed", "unknown"]);
          recorded[`${p}.flagged`] = { id: String(id), amount: String(c.amount), before, after: await balances(), row: routed, voucher: (await voucher(id, wallet)).status };
        },
      },
      {
        name: `scripted Fordefi failure (${c.failure})`,
        run: async ({ recorded }) => {
          const amount = FORDEFI.failures[c.failure];
          const before = await balances();
          const { id, wallet } = await c.deposit("clear", amount);
          const routed = await untilRow(id, ["completed", "failed", "unknown"]);
          const alert = new RegExp(`ERROR .*deposit routing (failed|outcome unknown).* chain_id=${c.id} request_id=${id} `);
          const alerted = await until("the routing alert in logs/worker.log", async () => readFileSync(join(stackDir(tag), "logs", "worker.log"), "utf8").split("\n").some((l) => alert.test(l)) || undefined, 30_000).catch(() => false);
          recorded[`${p}.failure`] = { id: String(id), amount: String(amount), before, after: await balances(), row: routed, voucher: (await voucher(id, wallet)).status, alerted };
        },
      },
    ],
    checks: [],
  };

  const delta = (x: Record<string, any>, w: string) => BigInt(x.after[w]) - BigInt(x.before[w]);
  journey.checks = [
    check(`${p}.clear`, `On ${c.id} a clear deposit's voucher answers 425 kyt_pending until its routing transfer is completed, then 200; the USDC moves from the vault to wallet 1`, (r) => {
      const x = need(r, `${p}.clear`);
      const polls = x.polls as { voucher: number; reason: string | null; row: string | null }[];
      const gated = polls.some((s) => s.voucher === 425 && s.reason === "kyt_pending" && s.row !== null && s.row !== "completed");
      const early = polls.some((s) => s.voucher === 200 && s.row !== "completed");
      const amount = BigInt(x.amount);
      // The deposit lands on the vault and the completed transfer takes it on: the vault nets 0 (routing can finish before any snapshot in between).
      const moved = delta(x, "vault") === 0n && delta(x, "clean") === amount && delta(x, "flagged") === 0n;
      const good = gated && !early && x.row?.status === "completed" && x.row?.destination_kind === "clean" && !!x.row?.tx_hash && moved;
      return verdict(good, JSON.stringify(x));
    }),
    check(`${p}.flagged`, `On ${c.id} a KYT-flagged deposit is routed to wallet 2, never to wallet 1, and its voucher is refused (403)`, (r) => {
      const x = need(r, `${p}.flagged`);
      const amount = BigInt(x.amount);
      const good = x.row?.status === "completed" && x.row?.destination_kind === "flagged" && x.voucher === 403 && delta(x, "flagged") === amount && delta(x, "clean") === 0n && delta(x, "vault") === 0n;
      return verdict(good, JSON.stringify(x));
    }),
    check(`${p}.failure`, `On ${c.id} a scripted Fordefi failure (${c.failure}) leaves the routing row failed or unknown, logs an ERROR alert, withholds the voucher and keeps the USDC on the vault`, (r) => {
      const x = need(r, `${p}.failure`);
      const good = ["failed", "unknown"].includes(x.row?.status) && x.alerted === true && x.voucher !== 200 && delta(x, "vault") === BigInt(x.amount) && delta(x, "clean") === 0n;
      return verdict(good, JSON.stringify(x));
    }),
  ];
  return journey;
}
