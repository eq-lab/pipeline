// Stellar trustee journey: email sign-in with roles from the Fordefi stand-in's groups, one backend action per area through the stand-in, a cash-book collision, a rejection, a rebuild, revocation; see docs/e2e.md "Trustee actions journey".

import { randomBytes, randomUUID } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import type { Check, Journey, Recorded } from "../lib/journey";
import { PORTS } from "../lib/env";
import { FORDEFI } from "../lib/fordefi";
import { STELLAR_CHAIN_ID } from "../lib/guard";
import { classic, Operation } from "../lib/stellar";
import { CHAIN, http, ok, ONE, until } from "../lib/stellar-world";
import { u32 } from "../../../packages/wallet-connect/src/stellar/contracts/scval";
import { passcodeFor } from "../passcode";
import loan, { chain, ids } from "./stellar-loan";

/** The loan journey's steps that give a Performing loan with a security record; they run on a scratch record. */
const SETUP = ["submit and approve", "draw", "debt token", "wire in and disburse", "collateral and margin call"];
const TERMINAL = ["done", "failed", "rejected", "rebuild_needed", "expired"];
const IN_FORDEFI = ["creating", "waiting_approval", "signed", "submitted"];
const GROUPS = Object.values(FORDEFI.roles).map((r) => r.group);

type Entry = Record<string, any>;
let token = "";
let email = "";
let loanId = 0;
let recordId = 0;
let drawSubmission: Entry;

const ref = () => randomBytes(32).toString("hex");
const now = () => Math.floor(Date.now() / 1000);
const me = async () => ok(await http("GET", "/v1/auth/me", { token }), "auth me");
const get = async (id: string): Promise<Entry> => ok(await http("GET", `/v1/trustee/actions/${id}`, { token }), "trustee action");
const post = (type: string, params: Entry) => http("POST", "/v1/trustee/actions", { token, body: { chain_id: Number(STELLAR_CHAIN_ID), type, params, idempotency_key: randomUUID() } });
const submit = async (type: string, params: Entry): Promise<Entry> => ok(await post(type, params), `submit ${type}`);

async function standIn(path: string, body: unknown = {}) {
  const r = await fetch(`http://localhost:${PORTS.fakes}/fordefi/e2e${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  if (!r.ok) throw new Error(`Fordefi stand-in ${path}: HTTP ${r.status} ${await r.text()}`);
}

/** Polls the action until `stop`; `seen` is every status it showed, in order. */
async function follow(id: string, stop = (a: Entry) => TERMINAL.includes(a.status), seen: string[] = []): Promise<Entry> {
  const a = await until(`trustee action ${id}`, async () => {
    const x = await get(id);
    if (seen.at(-1) !== x.status) seen.push(x.status);
    return stop(x) ? x : undefined;
  }, 180_000);
  return { id: a.id, type: a.type, role: a.role, status: a.status, error: a.error, txHash: a.tx_hash, fordefiTxId: a.fordefi_tx_id, rebuildOf: a.rebuild_of, seen };
}

const run = async (type: string, params: Entry) => follow((await submit(type, params)).id);

const journey: Journey = {
  chain: "stellar",
  name: "trustee",
  steps: [
    {
      name: "world",
      run: (ctx) => loan.steps[0].run(ctx),
    },
    {
      name: "sign in",
      run: async ({ tag, recorded }) => {
        email = `trustee-${Date.now()}@example.com`;
        const password = `E2e-${randomBytes(8).toString("hex")}!1`;
        ok(await http("POST", "/v1/auth/signup", { body: { email, password, captcha_token: "e2e" } }), "signup");
        const code = await until("the signup passcode in logs/api.log", async () => passcodeFor(tag, email), 30_000);
        ok(await http("POST", "/v1/auth/verify-otp", { body: { email, code } }), "verify-otp");
        token = ok(await http("POST", "/v1/auth/login", { body: { email, password } }), "login").token;
        const rolesBefore = (await me()).roles;
        await standIn("/members", { email, groups: GROUPS });
        const granted = await until("the role sync to grant the trustee role", async () => {
          const m = await me();
          return m.roles?.includes("trustee") ? m : undefined;
        }, 60_000);
        const vaults = ok(await http("GET", "/v1/trustee/vaults", { token }), "trustee vaults") as Entry[];
        recorded["trustee.signIn"] = { rolesBefore, rolesAfter: granted.roles, vaults: vaults.map((v) => v.role).sort() };
      },
    },
    {
      name: "loans to act on",
      run: async (ctx) => {
        const scratch: Recorded = {};
        for (const s of loan.steps.filter((x) => SETUP.includes(x.name))) await s.run({ ...ctx, recorded: scratch });
        loanId = (scratch["loan.draw"] as Entry).loanId;
        recordId = (scratch["loan.collateral"] as Entry).recordId;
        const next: Recorded = {};
        await loan.steps.find((x) => x.name === "submit and approve")!.run({ ...ctx, recorded: next });
        drawSubmission = next["loan.submission"] as Entry;
      },
    },
    {
      name: "loans: draw_loan",
      run: async ({ recorded }) => {
        const { metadata_uri, economics } = drawSubmission.drawLoan ?? {};
        // draw_loan is a Risk Council call: the RC vault schedules it, then executes it after its 5 s delay (up.sh).
        const scheduled = await run("draw_loan", { mode: "schedule", metadata_uri, economics });
        await sleep(8_000);
        const action = await run("draw_loan", { mode: "execute", metadata_uri, economics });
        const linked = await until("the API to link the submission to the drawn loan", async () => {
          const s = (ok(await http("GET", `/v1/loan-book/submissions?${CHAIN}`), "submissions") as Entry[]).find((x) => x.id === drawSubmission.id);
          return s?.loan_id ? s : undefined;
        }).catch(() => undefined);
        recorded["trustee.loans"] = { scheduled, action, linkedLoanId: linked?.loan_id ?? null };
      },
    },
    {
      name: "cash and wires: record_wire_in",
      run: async ({ recorded }) => {
        const { minter } = ids();
        const amount = 10n * ONE;
        const before = await chain<bigint>(minter, "bank_cash");
        const action = await run("record_wire_in", { receiver: minter, amount: amount.toString(), value_date: now(), ref_hash: ref() });
        recorded["trustee.cash"] = { action, amount: amount.toString(), bankDelta: ((await chain<bigint>(minter, "bank_cash")) - before).toString() };
      },
    },
    {
      name: "cash-book collision",
      run: async ({ recorded }) => {
        // record_income (cash reporter vault) and record_expense (trustee vault) both allocate a cash-book entry: one is in Fordefi at a time.
        const income = await submit("record_income", { amount: (10n * ONE).toString(), value_date: now(), ref_hash: ref() });
        const expense = await submit("record_expense", { delta: ONE.toString(), value_date: now(), ref_hash: ref() });
        const pairs: string[] = [];
        const [i, e] = await until("both cash-book actions to settle", async () => {
          const pair = await Promise.all([get(income.id), get(expense.id)]);
          const key = pair.map((a) => a.status).join(" / ");
          if (pairs.at(-1) !== key) pairs.push(key);
          return pair.every((a) => TERMINAL.includes(a.status)) ? pair : undefined;
        }, 240_000);
        const waited = pairs.some((p) => {
          const [a, b] = p.split(" / ");
          return IN_FORDEFI.includes(a) && b === "queued";
        });
        recorded["trustee.cashBook"] = { income: [i.role, i.status, i.error], expense: [e.role, e.status, e.error], pairs, waited };
      },
    },
    {
      name: "securities: revalue",
      run: async ({ recorded }) => {
        const action = await run("revalue", { record_id: recordId, value_per_unit: "2500", benchmark: "XAU", report_hash: ref() });
        recorded["trustee.securities"] = { action, value: (await chain<bigint>(ids().security, "collateral_value", [u32(loanId)])).toString() };
      },
    },
    {
      name: "securities: add_doc (security agent)",
      run: async ({ recorded }) => {
        const docs = async () => ((await chain<Entry>(ids().security, "record", [u32(recordId)])).docs as Entry[]).length;
        const before = await docs();
        const action = await run("add_doc", { record_id: recordId, kind: "Other", sha256: ref() });
        recorded["trustee.securityAgent"] = { action, added: (await docs()) - before };
      },
    },
    {
      name: "rejection",
      run: async ({ recorded }) => {
        const seen: string[] = [];
        const pending = await follow((await submit("revalue", { record_id: recordId, value_per_unit: "2400", benchmark: "XAU", report_hash: ref() })).id, (a) => a.status === "waiting_approval" || TERMINAL.includes(a.status), seen);
        await standIn(`/transactions/${pending.fordefiTxId}/reject`);
        recorded["trustee.rejected"] = await follow(pending.id, undefined, seen);
      },
    },
    {
      name: "rebuild",
      run: async ({ recorded }) => {
        // While the wire waits for approval, a transaction from the vault itself takes its sequence number: Fordefi's submit then fails txBAD_SEQ.
        const seen: string[] = [];
        const params = { receiver: ids().minter, amount: ONE.toString(), value_date: now(), ref_hash: ref() };
        const pending = await follow((await submit("record_wire_in", params)).id, (a) => a.status === "waiting_approval" || TERMINAL.includes(a.status), seen);
        await classic(FORDEFI.roles.cash_reporter.vault, [Operation.bumpSequence({ bumpTo: "0" })]);
        const failed = await follow(pending.id, undefined, seen);
        const rebuilt = ok(await http("POST", `/v1/trustee/actions/${failed.id}/rebuild`, { token }), "rebuild");
        recorded["trustee.rebuild"] = { failed, rebuild: await follow(rebuilt.id) };
      },
    },
    {
      name: "risk council: scheduled set_default",
      run: async ({ recorded }) => {
        const scheduled = await run("set_default", { mode: "schedule", loan_id: loanId });
        // The vault holds RISK_COUNCIL behind a 5 s delay (up.sh); executing before it passes fails at simulation.
        await sleep(8_000);
        const executed = await run("set_default", { mode: "execute", loan_id: loanId });
        const status = (await chain<Entry>(ids().registry, "mutable_loan_data", [u32(loanId)])).status[0];
        recorded["trustee.riskCouncil"] = { scheduled, executed, status };
      },
    },
    {
      name: "revocation",
      run: async ({ recorded }) => {
        await standIn("/members", { email, groups: [] });
        const roles = await until("the role sync to revoke the roles", async () => ((await me()).roles?.length === 0 ? [] : undefined), 60_000);
        const refused = await post("set_default", { mode: "schedule", loan_id: loanId });
        recorded["trustee.revoked"] = { roles, submitStatus: refused.status };
      },
    },
  ],
  checks: [],
};

function need(recorded: Recorded, key: string): Entry {
  const v = recorded[key];
  if (v === undefined) throw new Error(`"${key}" not recorded: the run stopped before it`);
  return v as Entry;
}
const check = (id: string, title: string, evaluate: (r: Recorded) => { ok: boolean; details?: string }): Check => ({ id, title, evaluate });
const verdict = (ok: boolean, details: unknown) => ({ ok, ...(ok ? {} : { details: JSON.stringify(details) }) });
/** Done on chain after waiting for the stand-in's quorum. */
const landed = (a: Entry) => a.status === "done" && !!a.txHash && a.seen.includes("waiting_approval");

journey.checks = [
  check("stellar.trustee.sign-in", "An email sign-in gets the trustee role and the role vaults from the Fordefi stand-in's groups, and none before", (r) => {
    const s = need(r, "trustee.signIn");
    return verdict(s.rolesBefore?.length === 0 && s.rolesAfter?.includes("trustee") && s.vaults.join() === Object.keys(FORDEFI.roles).sort().join(), s);
  }),
  check("stellar.trustee.loans", "The Risk Council vault schedules draw_loan, executes it after the delay, and the API links the submission to the drawn loan", (r) => {
    const l = need(r, "trustee.loans");
    return verdict(landed(l.scheduled) && landed(l.action) && l.scheduled.role === "risk_council" && l.action.role === "risk_council" && l.linkedLoanId !== null, l);
  }),
  check("stellar.trustee.cash", "record_wire_in from the cash reporter vault lands and books the wire into the Minter's bank cash", (r) => {
    const c = need(r, "trustee.cash");
    return verdict(landed(c.action) && c.action.role === "cash_reporter" && c.bankDelta === c.amount, c);
  }),
  check("stellar.trustee.cash-book", "Two cash-book actions of two roles: the second waits queued while the first is in Fordefi, then runs; both land", (r) => {
    const c = need(r, "trustee.cashBook");
    return verdict(c.income[1] === "done" && c.expense[1] === "done" && c.income[0] !== c.expense[0] && c.waited, c);
  }),
  check("stellar.trustee.securities", "revalue from the trustee vault lands and the security registry values the collateral at the new price", (r) => {
    const s = need(r, "trustee.securities");
    return verdict(landed(s.action) && s.value === (2500n * ONE).toString(), s);
  }),
  check("stellar.trustee.security-agent", "add_doc from the security agent vault lands and the record carries one more document", (r) => {
    const s = need(r, "trustee.securityAgent");
    return verdict(landed(s.action) && s.action.role === "security_agent" && s.added === 1, s);
  }),
  check("stellar.trustee.rejected", "An approver's rejection in Fordefi ends the action rejected, with nothing on chain", (r) => {
    const a = need(r, "trustee.rejected");
    return verdict(a.status === "rejected" && !a.txHash && a.seen.includes("waiting_approval"), a);
  }),
  check("stellar.trustee.rebuild", "A transaction whose sequence moved while it waited ends rebuild_needed; its rebuild lands", (r) => {
    const { failed, rebuild } = need(r, "trustee.rebuild");
    return verdict(failed.status === "rebuild_needed" && /bad_?seq/i.test(failed.error ?? "") && rebuild.rebuildOf === failed.id && landed(rebuild), { failed, rebuild });
  }),
  check("stellar.trustee.risk-council", "The Risk Council vault schedules set_default, executes it after the delay, and the loan is in Default", (r) => {
    const k = need(r, "trustee.riskCouncil");
    return verdict(landed(k.scheduled) && landed(k.executed) && k.executed.role === "risk_council" && k.status === "Default", k);
  }),
  check("stellar.trustee.revoked", "Removing the user from the groups revokes the roles on the same session; a submit is then refused with 403", (r) => {
    const v = need(r, "trustee.revoked");
    return verdict(v.roles.length === 0 && v.submitStatus === 403, v);
  }),
];

export default journey;
