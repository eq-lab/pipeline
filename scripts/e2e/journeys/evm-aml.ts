// EVM AML and KYT on Intercepta against the local stand-in: flagged addresses and deposits revoked or refused, clear ones allowed, unavailable ones never; see docs/e2e.md "EVM AML journey".

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { parseAbi, toHex, type Address, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { INTERCEPTA } from "../fakes";
import type { Journey, Recorded } from "../lib/journey";
import { anvil, EVM_CHAIN, evmWorld, read, send, type EvmWorld } from "../lib/evm-world";
import { EVM_CHAIN_ID } from "../lib/guard";
import { stackDir } from "../lib/stack";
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
const KYT_FLAGGED: Subject[] = ["kytFlagged"];
const KYT_CLEAR: Subject[] = ["kytClear"];
const KYT_UNAVAILABLE: Subject[] = ["kytNotFound", "kytServerError"];

let w: EvmWorld;
const deposits: Partial<Record<Subject, bigint>> = {};
const allowed = (s: Subject) => read<boolean>(w.whitelist, "isAllowed", [INTERCEPTA[s]]);
const rows = (tag: string, sql: string) => JSON.parse(psql(tag, `SELECT COALESCE(json_agg(t), '[]') FROM (${sql}) t;`)) as Record<string, unknown>[];
const amlRows = (tag: string, s: Subject) =>
  rows(tag, `SELECT provider, outcome, score, error_class FROM screenings WHERE chain_id = ${EVM_CHAIN_ID} AND check_kind = 'aml' AND subject = '${INTERCEPTA[s]}' ORDER BY id`);
const kytRows = (tag: string, s: Subject) =>
  rows(
    tag,
    `SELECT s.provider, s.outcome, s.score, s.error_class, s.subject AS tx_hash FROM screenings s JOIN contract_logs c ON c.chain_id = s.chain_id AND c.tx_hash = s.subject
     WHERE s.chain_id = ${EVM_CHAIN_ID} AND s.check_kind = 'kyt' AND c.event_name = 'DepositRequested' AND LOWER(c.params->>'user') = '${INTERCEPTA[s]}' ORDER BY s.id`,
  );

async function depositAndKyc(s: Subject): Promise<void> {
  const from = INTERCEPTA[s] as Address;
  await anvil.request({ method: "anvil_impersonateAccount", params: [from] } as never);
  await anvil.request({ method: "anvil_setBalance", params: [from, toHex(10n ** 20n)] } as never);
  await anvil.request({ method: "anvil_dealERC20", params: [from, w.usdc, toHex(DEPOSIT)] } as never);
  await send(from, w.usdc, erc20Abi, "approve", [w.dm, DEPOSIT]);
  deposits[s] = await send<bigint>(from, w.dm, depositManagerAbi, "requestDeposit", [DEPOSIT]);
  await sumsubGreen(w.env, EVM_CHAIN_ID, from);
}

const untilUnavailable = (tag: string, s: Subject, timeoutMs?: number) => {
  const screenings = KYT_UNAVAILABLE.includes(s) ? kytRows : amlRows;
  return until(`an unavailable screening of ${s}`, async () => screenings(tag, s).some((r) => r.outcome === "unavailable") || undefined, timeoutMs);
};

const journey: Journey = {
  chain: "evm",
  name: "aml",
  steps: [
    { name: "world", run: async ({ tag, recorded }) => void (w = await evmWorld(tag, recorded)) },
    {
      name: "flagged: revoked and refused",
      run: async ({ recorded }) => {
        const manager = privateKeyToAccount(w.env[`CHAIN_${EVM_CHAIN_ID}_RELAYER_SIGNER_KEY`] as Hex);
        for (const s of ["lazarus", "kytFlagged"] as Subject[]) await send(manager, w.whitelist, whitelistAbi, "allow", [INTERCEPTA[s]]);
        recorded["evm.aml.lazarus-allowed-before"] = await allowed("lazarus");
        recorded["evm.kyt.flagged-allowed-before"] = await allowed("kytFlagged");
        for (const s of [...FLAGGED, ...KYT_FLAGGED]) await depositAndKyc(s);
        await until("the relayer to revoke the flagged address", async () => !(await allowed("lazarus")) || undefined);
        await until("the relayer to revoke the flagged depositor", async () => !(await allowed("kytFlagged")) || undefined);
      },
    },
    {
      name: "clear: allowed",
      run: async () => {
        for (const s of [...CLEAR, ...KYT_CLEAR]) {
          await depositAndKyc(s);
          await until(`the relayer to allow ${s}`, async () => (await allowed(s)) || undefined);
        }
      },
    },
    {
      name: "unavailable: never allowed",
      run: async ({ tag }) => {
        for (const s of [...KYT_UNAVAILABLE, "serverError", "timeout"] as Subject[]) {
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
        for (const s of [...FLAGGED, ...CLEAR, ...UNAVAILABLE, ...KYT_FLAGGED, ...KYT_CLEAR, ...KYT_UNAVAILABLE]) {
          const address = INTERCEPTA[s];
          const voucher = await http("GET", `/v1/deposits/${deposits[s]}/voucher?wallet=${address}&${EVM_CHAIN}`);
          const kyt = psql(tag, `SELECT kyt_status FROM lp_profiles WHERE chain_id = ${EVM_CHAIN_ID} AND wallet_address = '${address}';`);
          subjects[s] = {
            address,
            allowed: await allowed(s),
            kytStatus: kyt === "" ? null : Number(kyt),
            voucherStatus: voucher.status,
            aml: amlRows(tag, s),
            kyt: kytRows(tag, s),
          };
        }
        recorded["evm.aml.subjects"] = subjects;
        recorded["evm.aml.providers"] = rows(
          tag,
          `SELECT check_kind, provider, outcome, count(*) AS n FROM screenings WHERE chain_id = ${EVM_CHAIN_ID} GROUP BY 1, 2, 3 ORDER BY 1, 2, 3`,
        );
        const fakes = readFileSync(join(stackDir(tag), "logs", "fakes.log"), "utf8").split("\n");
        recorded["evm.aml.vendor-calls"] = {
          crystal: fakes.filter((l) => l.includes("/crystal/")).length,
          interceptaKyt: fakes.filter((l) => l.includes(`/intercepta/v2/extension/kyt/transaction?chainId=${EVM_CHAIN_ID} `)).length,
        };
      },
    },
  ],
  checks: [],
};

const subjects = (r: Recorded, group: Subject[]) => group.map((s) => [s, need(r, "evm.aml.subjects")[s]] as const);
const outcomes = (x: { aml: { outcome: string }[] }) => x.aml.map((a) => a.outcome);
const kytOutcomes = (x: { kyt: { outcome: string }[] }) => x.kyt.map((a) => a.outcome);

journey.checks = [
  check("evm.aml.providers", "On 31337 every AML and every KYT screening is Intercepta's, each recorded; no Crystal call reached the stand-in", (r) => {
    const p = r["evm.aml.providers"] as { check_kind: string; provider: string }[] | undefined;
    const calls = need(r, "evm.aml.vendor-calls");
    const aml = (p ?? []).filter((x) => x.check_kind === "aml");
    const kyt = (p ?? []).filter((x) => x.check_kind === "kyt");
    const good = aml.length > 0 && kyt.length > 0 && [...aml, ...kyt].every((x) => x.provider === "Intercepta");
    return verdict(good && calls.crystal === 0 && calls.interceptaKyt > 0, `${JSON.stringify(p ?? null)}; vendor calls ${JSON.stringify(calls)}`);
  }),
  check("evm.kyt.flagged", "A flagged deposit (the guide's High transaction) KYT-fails its sender, who is revoked on the WhitelistRegistry and gets no voucher", (r) => {
    const before = r["evm.kyt.flagged-allowed-before"] === true;
    const good = subjects(r, KYT_FLAGGED).every(([, x]) => !x.allowed && x.kytStatus === 2 && x.voucherStatus !== 200 && kytOutcomes(x).includes("flagged"));
    return verdict(before && good, `allowed before revoke ${before}; ${JSON.stringify(subjects(r, KYT_FLAGGED))}`);
  }),
  check("evm.kyt.clear", "A clear deposit (the guide's Low transaction) lets its clear sender be allowed and gets its voucher", (r) => {
    const good = subjects(r, KYT_CLEAR).every(([, x]) => x.allowed && x.kytStatus === 1 && x.voucherStatus === 200 && kytOutcomes(x).includes("clear") && !kytOutcomes(x).includes("flagged"));
    return verdict(good, JSON.stringify(subjects(r, KYT_CLEAR)));
  }),
  check("evm.kyt.unavailable", "An unavailable deposit screening (404 not found, 503) never allows its sender, though the address is clear, and serves no voucher", (r) => {
    const good = subjects(r, KYT_UNAVAILABLE).every(([, x]) => !x.allowed && x.voucherStatus !== 200 && kytOutcomes(x).length > 0 && kytOutcomes(x).every((o) => o === "unavailable"));
    return verdict(good, JSON.stringify(subjects(r, KYT_UNAVAILABLE)));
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
