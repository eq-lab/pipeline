// Stellar AML on Intercepta against the local stand-in: flagged accounts revoked by set_authorized(false), clear ones authorized, unavailable ones never; see docs/e2e.md "Stellar AML journey".

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { xdr } from "@stellar/stellar-sdk";
import { STELLAR_INTERCEPTA, stellarSubject } from "../fakes";
import type { Journey, Recorded } from "../lib/journey";
import { STELLAR_CHAIN_ID as ID } from "../lib/guard";
import { stackDir } from "../lib/stack";
import { addr, classic, friendbot, i128, invoke, Keypair, pay, read, stackKey, trust } from "../lib/stellar";
import { CHAIN, ONE, http, psql, signMessage, signupLp, sumsubGreen, until, world, type World } from "../lib/stellar-world";
import { check, need, verdict } from "./stellar-lp";

const DEPOSIT = 100n * ONE;
const TICKS_MS = 12_000;

type Subject = keyof typeof STELLAR_INTERCEPTA;
const FLAGGED: Subject[] = ["flagged", "linkedFlagged"];
const CLEAR: Subject[] = ["clear", "linkedClear"];
const UNAVAILABLE: Subject[] = ["serverError", "timeout"];

let w: World;
const deposits: Partial<Record<Subject, bigint>> = {};
const pk = (s: Subject) => STELLAR_INTERCEPTA[s];
const plusdSac = () => w.env[`CHAIN_${ID}_RELAYER_STELLAR_PLUSD_SAC_ID`];
const authorized = (s: Subject) => read<boolean>(pk(s), plusdSac(), "authorized", [addr(pk(s))]);
const rows = (sql: string) => JSON.parse(psql(w.tag, `SELECT COALESCE(json_agg(t), '[]') FROM (${sql}) t;`)) as Record<string, unknown>[];
const amlRows = (s: Subject) =>
  rows(`SELECT provider, outcome, score, error_class FROM screenings WHERE chain_id = ${ID} AND check_kind = 'aml' AND subject = '${pk(s)}' ORDER BY id`);
const untilAml = (s: Subject, outcome: string) =>
  until(`a ${outcome} AML screening of ${s}`, async () => amlRows(s).some((r) => r.outcome === outcome) || undefined);

async function fund(s: Subject): Promise<Keypair> {
  const kp = stellarSubject(s);
  await friendbot(kp.publicKey());
  await classic(kp, [trust(w.usdc), trust(w.plusd)]);
  await classic(stackKey(w.tag, "usdc-issuer"), [pay(kp.publicKey(), w.usdc, DEPOSIT)]);
  return kp;
}

async function depositAndKyc(s: Subject, funded?: Keypair): Promise<void> {
  const kp = funded ?? (await fund(s));
  deposits[s] = (await invoke(kp, w.env.VITE_STELLAR_DEPOSIT_MANAGER_ID, "request_deposit", [addr(kp.publicKey()), i128(DEPOSIT)])) as bigint;
  await sumsubGreen(w.env, ID, kp.publicKey());
}

async function preAuthorize(s: Subject): Promise<void> {
  const relayer = Keypair.fromSecret(w.env[`CHAIN_${ID}_RELAYER_STELLAR_SIGNER_SECRET`]);
  const args = [addr(plusdSac()), xdr.ScVal.scvSymbol("set_authorized"), xdr.ScVal.scvVec([addr(pk(s)), xdr.ScVal.scvBool(true)]), addr(relayer.publicKey())];
  await until(`${s} authorized by the relayer key`, async () => {
    if (!(await authorized(s))) await invoke(relayer, w.env[`CHAIN_${ID}_RELAYER_STELLAR_ACCESS_MANAGER_ID`], "execute", args);
    return (await authorized(s)) || undefined;
  });
}

async function linkKyb(s: Subject, recorded: Recorded): Promise<void> {
  const kp = await fund(s);
  await signupLp(w.tag, { chainId: ID, address: kp.publicKey(), sign: (m) => signMessage(kp, m) }, recorded, `stellar.aml.linked.${s}`);
  psql(w.tag, `UPDATE lps SET kyb_status = 'Passed' WHERE stellar_address = '${kp.publicKey()}';`);
}

const journey: Journey = {
  chain: "stellar",
  name: "aml",
  steps: [
    { name: "world", run: async ({ tag, recorded }) => void (w = await world(tag, recorded)) },
    {
      name: "flagged: revoked",
      run: async ({ recorded }) => {
        const kp = await fund("flagged");
        await preAuthorize("flagged");
        recorded["stellar.aml.flagged-authorized-before"] = await authorized("flagged");
        await depositAndKyc("flagged", kp);
        await until("the relayer to revoke the flagged account", async () => !(await authorized("flagged")) || undefined);
      },
    },
    {
      name: "clear: authorized",
      run: async () => {
        await depositAndKyc("clear");
        await until("the relayer to authorize the clear account", async () => (await authorized("clear")) || undefined);
      },
    },
    {
      name: "linked settlement addresses",
      run: async ({ recorded }) => {
        await linkKyb("linkedClear", recorded);
        await until("the relayer to authorize the clear linked address", async () => (await authorized("linkedClear")) || undefined);
        await linkKyb("linkedFlagged", recorded);
        await untilAml("linkedFlagged", "flagged");
      },
    },
    {
      name: "unavailable: never authorized",
      run: async () => {
        for (const s of UNAVAILABLE) {
          await depositAndKyc(s);
          await untilAml(s, "unavailable");
        }
        await sleep(TICKS_MS);
      },
    },
    {
      name: "evidence",
      run: async ({ tag, recorded }) => {
        const subjects: Record<string, unknown> = {};
        for (const s of [...FLAGGED, ...CLEAR, ...UNAVAILABLE]) {
          const voucher = deposits[s] === undefined ? null : (await http("GET", `/v1/deposits/${deposits[s]}/voucher?wallet=${pk(s)}&${CHAIN}`)).status;
          const kyt = psql(tag, `SELECT kyt_status FROM lp_profiles WHERE chain_id = ${ID} AND wallet_address = '${pk(s)}';`);
          subjects[s] = { address: pk(s), authorized: await authorized(s), kytStatus: kyt === "" ? null : Number(kyt), voucherStatus: voucher, aml: amlRows(s) };
        }
        recorded["stellar.aml.subjects"] = subjects;
        recorded["stellar.aml.providers"] = rows(`SELECT check_kind, provider, outcome, count(*) AS n FROM screenings WHERE chain_id = ${ID} GROUP BY 1, 2, 3 ORDER BY 1, 2, 3`);
        const fakes = readFileSync(join(stackDir(tag), "logs", "fakes.log"), "utf8").split("\n");
        recorded["stellar.aml.vendor-calls"] = {
          ellipticWallet: fakes.filter((l) => l.includes("/elliptic/v2/wallet/")).length,
          ellipticAnalyses: fakes.filter((l) => l.includes("/elliptic/v2/analyses/")).length,
          interceptaStellar: fakes.filter((l) => /\/intercepta\/v2\/extension\/account\/G[A-Z2-7]{55}\/[a-z-]+\?chainId=stellar /.test(l)).length,
        };
      },
    },
  ],
  checks: [],
};

const subjects = (r: Recorded, group: Subject[]) => group.map((s) => [s, need(r, "stellar.aml.subjects")[s]] as const);
const outcomes = (x: { aml: { outcome: string }[] }) => x.aml.map((a) => a.outcome);

journey.checks = [
  check("stellar.aml.providers", `On ${ID} every AML screening is Intercepta's and every KYT screening Elliptic's, each recorded; no Elliptic wallet (AML) call reached the stand-in`, (r) => {
    const p = (r["stellar.aml.providers"] as { check_kind: string; provider: string }[] | undefined) ?? [];
    const calls = need(r, "stellar.aml.vendor-calls");
    const aml = p.filter((x) => x.check_kind === "aml");
    const kyt = p.filter((x) => x.check_kind === "kyt");
    const good = aml.length > 0 && kyt.length > 0 && aml.every((x) => x.provider === "Intercepta") && kyt.every((x) => x.provider === "Elliptic");
    return verdict(good && calls.ellipticWallet === 0 && calls.interceptaStellar > 0, `${JSON.stringify(p)}; vendor calls ${JSON.stringify(calls)}`);
  }),
  check("stellar.aml.flagged", "A flagged account (depositor, linked settlement address) is KYT-failed, not authorized on PLUSD (the depositor revoked by set_authorized(false)) and gets no voucher", (r) => {
    const before = r["stellar.aml.flagged-authorized-before"] === true;
    const good = subjects(r, FLAGGED).every(([, x]) => !x.authorized && x.kytStatus === 2 && x.voucherStatus !== 200 && outcomes(x).includes("flagged"));
    return verdict(before && good, `authorized before revoke ${before}; ${JSON.stringify(subjects(r, FLAGGED))}`);
  }),
  check("stellar.aml.clear", "A clear account (depositor, linked settlement address) is authorized on PLUSD; the depositor gets its voucher", (r) => {
    const good = subjects(r, CLEAR).every(([s, x]) => x.authorized && x.kytStatus === 1 && (s !== "clear" || x.voucherStatus === 200) && outcomes(x).includes("clear") && !outcomes(x).includes("flagged"));
    return verdict(good, JSON.stringify(subjects(r, CLEAR)));
  }),
  check("stellar.aml.unavailable", "Unavailable (5xx, timeout) leaves the account unscreened: never authorized, no voucher", (r) => {
    const good = subjects(r, UNAVAILABLE).every(([, x]) => !x.authorized && x.kytStatus === null && x.voucherStatus !== 200 && outcomes(x).length > 0 && outcomes(x).every((o) => o === "unavailable"));
    return verdict(good, JSON.stringify(subjects(r, UNAVAILABLE)));
  }),
];

export default journey;
