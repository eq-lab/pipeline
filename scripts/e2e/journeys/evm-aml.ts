// EVM AML on Intercepta against the local stand-in: flagged addresses revoked or refused, clear ones allowed, unavailable ones never; see docs/e2e.md "EVM AML journey".

import { setTimeout as sleep } from "node:timers/promises";
import { parseAbi, toHex, type Address, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { INTERCEPTA } from "../fakes";
import type { Journey, Recorded } from "../lib/journey";
import { anvil, EVM_CHAIN, evmWorld, read, send, type EvmWorld } from "../lib/evm-world";
import { EVM_CHAIN_ID } from "../lib/guard";
import { http, psql, sumsubGreen, until } from "../lib/stellar-world";
import { depositManagerAbi } from "../../../packages/frontend/src/wallet/evm/abis/depositManager";
import { erc20Abi } from "../../../packages/frontend/src/wallet/evm/abis/erc20";
import { check, need, verdict } from "./stellar-lp";

const DEPOSIT = 1_000_000_000n;
const TICKS_MS = 12_000;
const whitelistAbi = parseAbi(["function allow(address user)"]);

type Subject = keyof typeof INTERCEPTA;
const FLAGGED: Subject[] = ["lazarus", "garantex"];
const CLEAR: Subject[] = ["clean", "fresh", "rateLimitedOnce"];
const UNAVAILABLE: Subject[] = ["serverError", "timeout", "rateLimited"];

let w: EvmWorld;
const deposits: Partial<Record<Subject, bigint>> = {};
const allowed = (s: Subject) => read<boolean>(w.whitelist, "isAllowed", [INTERCEPTA[s]]);
const rows = (tag: string, sql: string) => JSON.parse(psql(tag, `SELECT COALESCE(json_agg(t), '[]') FROM (${sql}) t;`)) as Record<string, unknown>[];
const amlRows = (tag: string, s: Subject) =>
  rows(tag, `SELECT provider, outcome, score, error_class FROM screenings WHERE chain_id = ${EVM_CHAIN_ID} AND check_kind = 'aml' AND subject = '${INTERCEPTA[s]}' ORDER BY id`);

async function depositAndKyc(s: Subject): Promise<void> {
  const from = INTERCEPTA[s] as Address;
  await anvil.request({ method: "anvil_impersonateAccount", params: [from] } as never);
  await anvil.request({ method: "anvil_setBalance", params: [from, toHex(10n ** 20n)] } as never);
  await anvil.request({ method: "anvil_dealERC20", params: [from, w.usdc, toHex(DEPOSIT)] } as never);
  await send(from, w.usdc, erc20Abi, "approve", [w.dm, DEPOSIT]);
  deposits[s] = await send<bigint>(from, w.dm, depositManagerAbi, "requestDeposit", [DEPOSIT]);
  await sumsubGreen(w.env, EVM_CHAIN_ID, from);
}

const untilUnavailable = (tag: string, s: Subject, timeoutMs?: number) =>
  until(`an unavailable AML screening of ${s}`, async () => amlRows(tag, s).some((r) => r.outcome === "unavailable") || undefined, timeoutMs);

const journey: Journey = {
  chain: "evm",
  name: "aml",
  steps: [
    { name: "world", run: async ({ tag, recorded }) => void (w = await evmWorld(tag, recorded)) },
    {
      name: "flagged: revoked and refused",
      run: async ({ recorded }) => {
        const manager = privateKeyToAccount(w.env[`CHAIN_${EVM_CHAIN_ID}_RELAYER_SIGNER_KEY`] as Hex);
        await send(manager, w.whitelist, whitelistAbi, "allow", [INTERCEPTA.lazarus]);
        recorded["evm.aml.lazarus-allowed-before"] = await allowed("lazarus");
        for (const s of FLAGGED) await depositAndKyc(s);
        await until("the relayer to revoke the flagged address", async () => !(await allowed("lazarus")) || undefined);
      },
    },
    {
      name: "clear: allowed",
      run: async () => {
        for (const s of CLEAR) {
          await depositAndKyc(s);
          await until(`the relayer to allow ${s}`, async () => (await allowed(s)) || undefined);
        }
      },
    },
    {
      name: "unavailable: never allowed",
      run: async ({ tag }) => {
        for (const s of ["serverError", "timeout"] as Subject[]) {
          await depositAndKyc(s);
          await untilUnavailable(tag, s);
        }
        await depositAndKyc("rateLimited");
        await untilUnavailable(tag, "rateLimited", 300_000);
        await sleep(TICKS_MS);
      },
    },
    {
      name: "evidence",
      run: async ({ tag, recorded }) => {
        const subjects: Record<string, unknown> = {};
        for (const s of [...FLAGGED, ...CLEAR, ...UNAVAILABLE]) {
          const address = INTERCEPTA[s];
          const voucher = await http("GET", `/v1/deposits/${deposits[s]}/voucher?wallet=${address}&${EVM_CHAIN}`);
          const kyt = psql(tag, `SELECT kyt_status FROM lp_profiles WHERE chain_id = ${EVM_CHAIN_ID} AND wallet_address = '${address}';`);
          subjects[s] = {
            address,
            allowed: await allowed(s),
            kytStatus: kyt === "" ? null : Number(kyt),
            voucherStatus: voucher.status,
            aml: amlRows(tag, s),
          };
        }
        recorded["evm.aml.subjects"] = subjects;
        recorded["evm.aml.providers"] = rows(
          tag,
          `SELECT check_kind, provider, outcome, count(*) AS n FROM screenings WHERE chain_id = ${EVM_CHAIN_ID} GROUP BY 1, 2, 3 ORDER BY 1, 2, 3`,
        );
      },
    },
  ],
  checks: [],
};

const subjects = (r: Recorded, group: Subject[]) => group.map((s) => [s, need(r, "evm.aml.subjects")[s]] as const);
const outcomes = (x: { aml: { outcome: string }[] }) => x.aml.map((a) => a.outcome);

journey.checks = [
  check("evm.aml.providers", "On 31337 every AML screening is Intercepta's and every KYT screening Crystal's, each recorded", (r) => {
    const p = r["evm.aml.providers"] as { check_kind: string; provider: string }[] | undefined;
    const aml = (p ?? []).filter((x) => x.check_kind === "aml");
    const kyt = (p ?? []).filter((x) => x.check_kind === "kyt");
    const good = aml.length > 0 && kyt.length > 0 && aml.every((x) => x.provider === "Intercepta") && kyt.every((x) => x.provider === "Crystal");
    return verdict(good, JSON.stringify(p ?? null));
  }),
  check("evm.aml.flagged", "A flagged address (Lazarus, Garantex) is KYT-failed, revoked on the WhitelistRegistry if allowed, and gets no voucher", (r) => {
    const before = r["evm.aml.lazarus-allowed-before"] === true;
    const good = subjects(r, FLAGGED).every(([, x]) => !x.allowed && x.kytStatus === 2 && x.voucherStatus !== 200 && outcomes(x).includes("flagged"));
    return verdict(before && good, `allowed before revoke ${before}; ${JSON.stringify(subjects(r, FLAGGED))}`);
  }),
  check("evm.aml.clear", "A clear address (ordinary wallet, fresh address, 429 then success) is allowed and gets its voucher", (r) => {
    const good = subjects(r, CLEAR).every(([, x]) => x.allowed && x.kytStatus === 1 && x.voucherStatus === 200 && outcomes(x).includes("clear") && !outcomes(x).includes("flagged"));
    return verdict(good, JSON.stringify(subjects(r, CLEAR)));
  }),
  check("evm.aml.unavailable", "Unavailable (5xx, timeout, exhausted 429 retries) leaves the address unscreened: never allowed, no voucher", (r) => {
    const good = subjects(r, UNAVAILABLE).every(([, x]) => !x.allowed && x.kytStatus === null &&x.voucherStatus !== 200 && outcomes(x).length > 0 && outcomes(x).every((o) => o === "unavailable"));
    return verdict(good, JSON.stringify(subjects(r, UNAVAILABLE)));
  }),
];

export default journey;
