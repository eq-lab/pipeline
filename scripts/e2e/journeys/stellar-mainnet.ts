// Stellar mainnet with the real Intercepta: the owner's funded LP deposits and withdraws the configured tiny amounts; see docs/e2e.md "Stellar mainnet profile".

import { join } from "node:path";
import type { Journey } from "../lib/journey";
import { MAINNET_CHAIN_ID as ID } from "../lib/guard";
import { loadMainnetConfig, type MainnetConfig } from "../lib/mainnet";
import { readJson, stackDir } from "../lib/stack";
import { addr, i128, invoke, read, u128, useNetwork } from "../lib/stellar";
import { http, ok, psql, sumsubGreen, until } from "../lib/stellar-world";
import { check, claimArgs, need, verdict } from "./stellar-lp";

const RATE_ONE = 1_000_000n;
// Intercepta may not have indexed a fresh mainnet transaction yet (409), so the screening takes several relayer ticks.
const SCREENING_MS = 15 * 60_000;

let c: MainnetConfig;
let env: Record<string, string>;
const lp = () => c.lp.publicKey();
const s = (o: Record<string, unknown>) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, typeof v === "bigint" ? v.toString() : v]));
const balance = (token: string) => read<bigint>(lp(), token, "balance", [addr(lp())]);
const authorized = () => read<boolean>(lp(), c.addresses.plusd, "authorized", [addr(lp())]);
const rows = (tag: string, sql: string) => JSON.parse(psql(tag, `SELECT COALESCE(json_agg(t), '[]') FROM (${sql}) t;`)) as Record<string, unknown>[];
const voucher = (kind: "deposits" | "withdrawals", id: bigint) =>
  until(
    `the ${kind} voucher of request ${id}`,
    async () => {
      const r = await http("GET", `/v1/${kind}/${id}/voucher?wallet=${lp()}&chain_id=${ID}`);
      return r.status === 403 || r.status === 404 ? undefined : (ok(r, `${kind} voucher`) as { amount: string; user: string; signature: string; deadline: string });
    },
    SCREENING_MS,
  );

const journey: Journey = {
  chain: "stellar",
  name: "mainnet",
  network: "mainnet",
  steps: [
    {
      name: "config",
      run: ({ tag, recorded }) => {
        c = loadMainnetConfig();
        useNetwork(c.network);
        env = readJson<Record<string, string>>(join(stackDir(tag), "env.json")) ?? {};
        if (env[`CHAIN_${ID}_API_STELLAR_DM_CONTRACT_ID`] !== c.addresses.deposit_manager) throw new Error("the stack runs another deposit manager than E2E_MAINNET_DEPOSIT_MANAGER_ID: up.sh and run.ts need the same config");
        recorded["mainnet.config"] = s({ lp: lp(), deposit: c.amounts.deposit, withdrawal: c.amounts.withdrawal });
      },
    },
    {
      name: "deposit request",
      run: async ({ recorded }) => {
        const authorizedBefore = await authorized();
        const before = await balance(c.addresses.usdc);
        const id = (await invoke(c.lp, c.addresses.deposit_manager, "request_deposit", [addr(lp()), i128(c.amounts.deposit)])) as bigint;
        recorded["mainnet.deposit"] = s({ id, amount: c.amounts.deposit, usdcDelta: (await balance(c.addresses.usdc)) - before, authorizedBefore });
      },
    },
    {
      name: "kyc, screening and authorization",
      run: async ({ recorded }) => {
        await sumsubGreen(env, ID, lp());
        await until("the relayer to authorize the LP on PLUSD (AML and KYT clear on Intercepta)", async () => (await authorized()) || undefined, SCREENING_MS);
        recorded["mainnet.deposit"] = { ...need(recorded, "mainnet.deposit"), authorizedAfter: true };
      },
    },
    {
      name: "deposit voucher and claim",
      run: async ({ recorded }) => {
        const dep = need(recorded, "mainnet.deposit");
        const id = BigInt(dep.id);
        const v = await voucher("deposits", id);
        const before = await balance(c.addresses.plusd);
        await invoke(c.lp, c.addresses.deposit_manager, "claim_request", claimArgs(id, v));
        const req = await read<{ claimed: boolean }>(lp(), c.addresses.deposit_manager, "get_request", [u128(id)]);
        recorded["mainnet.deposit"] = { ...dep, voucher: { amount: v.amount, user: v.user }, plusdDelta: ((await balance(c.addresses.plusd)) - before).toString(), claimedOnChain: req.claimed };
      },
    },
    {
      // Before the withdrawal: run.ts stops at the first failing step (e.g. TooEarly), and the screening evidence must survive that.
      name: "evidence",
      run: async ({ tag, recorded }) => {
        const deposits = `SELECT tx_hash, kyt_status FROM contract_logs WHERE chain_id = ${ID} AND event_name = 'DepositRequested' AND params->>'user' = '${lp()}'`;
        const screened = (kind: string, subject: string) =>
          rows(tag, `SELECT provider, outcome, score, error_class, length(raw_response) AS raw_length FROM screenings WHERE chain_id = ${ID} AND check_kind = '${kind}' AND subject ${subject} ORDER BY id`);
        const kyt = psql(tag, `SELECT kyt_status FROM lp_profiles WHERE chain_id = ${ID} AND wallet_address = '${lp()}';`);
        recorded["mainnet.screenings"] = {
          aml: screened("aml", `= '${lp()}'`),
          kyt: screened("kyt", `IN (SELECT tx_hash FROM (${deposits}) d)`),
          deposits: rows(tag, deposits),
          profileKytStatus: kyt === "" ? null : Number(kyt),
        };
      },
    },
    {
      name: "withdrawal",
      run: async ({ recorded }) => {
        const wq = c.addresses.withdrawal_queue;
        const plusdBefore = await balance(c.addresses.plusd);
        const [id] = (await invoke(c.lp, wq, "request_withdrawal", [addr(lp()), i128(c.amounts.withdrawal)])) as [bigint, bigint];
        const plusdDelta = (await balance(c.addresses.plusd)) - plusdBefore;
        const v = await voucher("withdrawals", id);
        const usdcBefore = await balance(c.addresses.usdc);
        await invoke(c.lp, wq, "claim_request", claimArgs(id, v));
        const req = await read<{ claimed: boolean }>(lp(), wq, "get_request", [u128(id)]);
        recorded["mainnet.withdrawal"] = s({ id, amount: c.amounts.withdrawal, plusdDelta, rate: await read<bigint>(lp(), wq, "rate"), usdcDelta: (await balance(c.addresses.usdc)) - usdcBefore, claimedOnChain: req.claimed });
      },
    },
  ],
  checks: [],
};

type Row = { provider: string; outcome: string; raw_length: number | null };
const screened = (list: Row[]) => list.length > 0 && list.every((r) => r.provider === "Intercepta") && list.some((r) => r.outcome === "clear" && (r.raw_length ?? 0) > 0) && !list.some((r) => r.outcome === "flagged");

journey.checks = [
  check("stellar.mainnet.screenings", "On mainnet the LP's AML (address) and its deposit's KYT (transaction) are Intercepta's, clear, with the vendor's raw body kept", (r) => {
    const x = need(r, "mainnet.screenings");
    const good = screened(x.aml) && screened(x.kyt) && x.profileKytStatus === 1 && x.deposits.length > 0 && x.deposits.every((d: { kyt_status: unknown }) => d.kyt_status === 1);
    return verdict(good, JSON.stringify(x));
  }),
  check("stellar.mainnet.clean-deposit", "A clean mainnet deposit moves the USDC, authorizes the LP on PLUSD, gets its voucher and the claim mints the PLUSD", (r) => {
    const d = need(r, "mainnet.deposit");
    const good = d.usdcDelta === `-${d.amount}` && d.authorizedAfter === true && d.voucher?.amount === d.amount && d.voucher?.user === need(r, "mainnet.config").lp && d.plusdDelta === d.amount && d.claimedOnChain === true;
    return verdict(good, JSON.stringify(d));
  }),
  check("stellar.mainnet.withdrawal", "A small mainnet withdrawal burns the PLUSD and pays USDC at the queue rate", (r) => {
    const w = need(r, "mainnet.withdrawal");
    const expected = (BigInt(w.amount) * BigInt(w.rate)) / RATE_ONE;
    return verdict(w.plusdDelta === `-${w.amount}` && w.usdcDelta === expected.toString() && w.claimedOnChain === true, JSON.stringify(w));
  }),
];

export default journey;
