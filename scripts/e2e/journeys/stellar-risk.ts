// Stellar Risk Council journey: pause → the LP's calls refused → unpause → the same calls succeed; then a second loan: Default refused for other keys → Default → write down → close; see docs/e2e.md "Risk Council".

import { setTimeout as sleep } from "node:timers/promises";
import type { Journey } from "../lib/journey";
import { addr, assemble, Contract, friendbot, i128, invoke, Keypair, read, send, stackKey } from "../lib/stellar";
import { CHAIN, http, ok, ONE, until, world, type World } from "../lib/stellar-world";
import { STANDALONE_PASSPHRASE, STELLAR_CHAIN_ID } from "../lib/guard";
import { recordThenSign, type PendingRecord, type TxRecorder } from "../../../packages/wallet-connect/src/stellar/recordThenSign";
import { check, need, verdict } from "./stellar-lp";
import { encodeRiskCouncilArgs } from "../../../packages/wallet-connect/src/stellar/contracts/riskCouncil";
import { u32 } from "../../../packages/wallet-connect/src/stellar/contracts/scval";
import loan, { chain, execute, ids } from "./stellar-loan";
import lp, { claimArgs, voucher } from "./stellar-lp";
import { rejection, riskApi, riskChecks } from "./risk-checks";
import { recoverDefaulted, recoveryChecks } from "./stellar-default";

const DEPOSIT = 20n * ONE;
const STAKE = 8n * ONE;
const SHARES = 5n * ONE * 1_000_000n; // sPLUSD has decimals_offset 6
const WITHDRAW = 5n * ONE;
/** The loan journey's steps that take a loan to Performing; they run on a scratch record, the loan journey's own figures stay as they are. */
const ORIGINATE = ["submit and approve", "draw", "debt token", "wire in and disburse"];

type Entry = Record<string, any>;
let w: World;
let council: Keypair;
let loanId = 0;
let debtSac = "";
let pending: { id: bigint; voucher: Awaited<ReturnType<typeof voucher>> };
const me = () => w.lp.publicKey();
const api = riskApi(CHAIN,() => w.trusteeToken, () => loanId);
const targets = () => ({ deposit: w.env.VITE_STELLAR_DEPOSIT_MANAGER_ID, vault: w.env.VITE_STELLAR_STAKED_PLUSD_ID, queue: w.env.VITE_STELLAR_WITHDRAWAL_QUEUE_ID });

/** What the LP does with each contract; a paused one rejects its call. */
async function attempt(): Promise<Record<string, string | null>> {
  const { deposit, vault, queue } = targets();
  const lpAll = [addr(me()), addr(me()), addr(me())];
  const ops: Record<string, () => Promise<unknown>> = {
    "deposit request": () => invoke(w.lp, deposit, "request_deposit", [addr(me()), i128(DEPOSIT)]),
    stake: () => invoke(w.lp, vault, "deposit", [i128(STAKE), ...lpAll]),
    unstake: () => invoke(w.lp, vault, "redeem", [i128(SHARES), ...lpAll]),
    "withdrawal request": () => invoke(w.lp, queue, "request_withdrawal", [addr(me()), i128(WITHDRAW)]),
    "withdrawal claim": () => invoke(w.lp, queue, "claim_request", claimArgs(pending.id, pending.voucher)),
  };
  const errors: Record<string, string | null> = {};
  for (const [name, op] of Object.entries(ops)) errors[name] = await rejection(op);
  return errors;
}

const pausedFlags = async () => Object.fromEntries(await Promise.all(Object.entries(targets()).map(async ([k, id]) => [k, await read<boolean>(me(), id, "paused")])));

/** Pause and unpause go through the AccessManager's `execute`; the target receives the AccessManager as its caller argument. */
const setPaused = async (signer: Keypair, fn: "pause" | "unpause") => {
  for (const target of Object.values(targets())) await execute(signer, target, fn, [addr(ids().am)]);
};

async function yieldFigures() {
  const { vault } = ids();
  return {
    vaultAssets: (await chain<bigint>(vault, "total_assets")).toString(),
    mintedYield: (await api.financials()).minted_yield,
    weightedRate: (await api.book()).weighted_rate,
    cumulativeYield: await api.cumulativeYield(),
    accrued: await api.accrued(),
  };
}

const journey: Journey = {
  chain: "stellar",
  name: "risk",
  steps: [
    {
      name: "world",
      run: async (ctx) => {
        for (const s of [lp.steps[0], loan.steps[0]]) await s.run(ctx);
        w = await world(ctx.tag, ctx.recorded);
        council = stackKey(ctx.tag, "risk-council");
      },
    },
    {
      name: "prepare the LP",
      run: async () => {
        // PLUSD to stake and an unclaimed withdrawal request to claim while paused; the LP is KYC'd by the LP journey.
        const { deposit, queue } = targets();
        const depositId = (await invoke(w.lp, deposit, "request_deposit", [addr(me()), i128(DEPOSIT)])) as bigint;
        await invoke(w.lp, deposit, "claim_request", claimArgs(depositId, await voucher("deposits", depositId)));
        const [id] = (await invoke(w.lp, queue, "request_withdrawal", [addr(me()), i128(WITHDRAW)])) as [bigint, bigint];
        pending = { id, voucher: await voucher("withdrawals", id) };
      },
    },
    {
      name: "pause",
      run: async ({ recorded }) => {
        await setPaused(council, "pause");
        recorded["risk.pause"] = { by: council.publicKey(), paused: await pausedFlags(), errors: await attempt() };
      },
    },
    {
      name: "unpause",
      run: async ({ recorded }) => {
        // The pinned justfile maps `pause` to PAUSER and leaves `unpause` to ADMIN, which the deployer holds.
        await setPaused(w.deployer, "unpause");
        recorded["risk.unpause"] = { by: w.deployer.publicKey(), paused: await pausedFlags(), errors: await attempt() };
      },
    },
    {
      name: "recover a defaulted loan",
      run: async (ctx) => {
        const scratch: Record<string, Entry> = {};
        for (const s of loan.steps.filter((x) => ORIGINATE.includes(x.name))) await s.run({ ...ctx, recorded: scratch });
        await recoverDefaulted(ctx, w, council, scratch["loan.draw"].loanId);
      },
    },
    {
      name: "second loan",
      run: async (ctx) => {
        const scratch: Record<string, Entry> = {};
        for (const s of loan.steps.filter((x) => ORIGINATE.includes(x.name))) await s.run({ ...ctx, recorded: scratch });
        loanId = scratch["loan.draw"].loanId;
        debtSac = (scratch["loan.debtToken"] as { sac: string }).sac;
      },
    },
    {
      // A recorded transaction that never reached the chain, its sequence number since taken by another: the trustee app's signing path must not warn about it (#3041).
      name: "stale trustee record",
      run: async ({ tag, recorded }) => {
        const trustee = stackKey(tag, "trustee");
        const vault = trustee.publicKey();
        const build = (fn: string) => assemble(vault, new Contract(ids().registry).call(fn, u32(loanId)), fn);
        const token = () => ({ token: w.trusteeToken });
        const list = async () => (ok(await http("GET", `/v1/trustee-transactions?status=not_on_chain&chain_id=${STELLAR_CHAIN_ID}&limit=200`, token()), "pending records") as { items: PendingRecord[] }).items;
        const record = async (xdr: string) => (ok(await http("POST", "/v1/trustee-transactions", { ...token(), body: { chain_id: Number(STELLAR_CHAIN_ID), xdr } }), "record") as { hash: string }).hash;
        /** Signs through the app's `recordThenSign`, declining any warning; the warning it raised, or null once the transaction went through. */
        const act = async (fn: string) => {
          let warning: string | null = null;
          const recorder: TxRecorder = { record, pendingRecords: list, reportSignedHash: async () => undefined, confirm: (message) => ((warning = message), false) };
          const sign = recordThenSign(async (xdr) => ({ signedTxXdr: xdr }) as never, recorder);
          try {
            const { signedTxXdr } = await sign((await build(fn)).toXDR(), { networkPassphrase: STANDALONE_PASSPHRASE });
            await send(trustee, signedTxXdr, fn);
          } catch (e) {
            if (warning === null) throw e;
          }
          return warning as string | null;
        };
        const stale = (await build("loan_money")).toXDR();
        const hash = await record(stale);
        // While its sequence number is still free the record must raise the warning, or the check below proves nothing.
        const whileLive = await act("mutable_loan_data");
        await invoke(trustee, ids().registry, "loan_money", [u32(loanId)]);
        const stillPending = (await list()).some((p) => p.hash === hash);
        recorded["risk.staleRecord"] = { stillPending, whileLive, afterConsumed: await act("mutable_loan_data") };
      },
    },
    {
      name: "default refused",
      run: async ({ tag, recorded }) => {
        const originator = Keypair.random();
        await friendbot(originator.publicKey());
        const attempts = [];
        for (const [who, key] of [["trustee", stackKey(tag, "trustee")], ["originator", originator]] as const)
          attempts.push({ who, error: await rejection(() => execute(key, ids().registry, "set_default", encodeRiskCouncilArgs({ fn: "set_default", loanId }))) });
        const m = await chain<Entry>(ids().registry, "mutable_loan_data", [u32(loanId)]);
        recorded["risk.defaultRefused"] = { attempts, statusAfter: m.status[0] };
      },
    },
    {
      name: "default",
      run: async ({ recorded }) => {
        const { registry } = ids();
        const before = await api.defaulted();
        await execute(council, registry, "set_default", encodeRiskCouncilArgs({ fn: "set_default", loanId }));
        const money = await chain<Entry>(registry, "loan_money", [u32(loanId)]);
        const status = (await chain<Entry>(registry, "mutable_loan_data", [u32(loanId)])).status[0];
        const entry = await until("the API to show the loan defaulted", async () => {
          const e = await api.entry();
          return e?.onchain_status === "Default" && (await api.defaulted()) === before + 1 ? e : undefined;
        });
        const detail = await api.financials();
        recorded["risk.default"] = {
          chain: { status, outstanding6: ((money.outstanding as bigint) / 10n).toString() },
          api: { book: entry.onchain_status, detail: [detail.status, detail.onchain_status], attention: [before, await api.defaulted()], atRiskSenior: (await api.book()).at_risk_wl_and_default_senior },
        };
        const first = await yieldFigures();
        await sleep(15_000);
        recorded["risk.noYield"] = { after: first, later: await yieldFigures() };
      },
    },
    {
      name: "write down and close",
      run: async ({ recorded }) => {
        const { registry } = ids();
        const outstanding = (await chain<Entry>(registry, "loan_money", [u32(loanId)])).outstanding as bigint;
        await execute(council, registry, "write_down", encodeRiskCouncilArgs({ fn: "write_down", loanId, amount: outstanding.toString() }));
        await execute(council, registry, "close_defaulted", encodeRiskCouncilArgs({ fn: "close_defaulted", loanId, reason: "Default" }));
        const m = await chain<Entry>(registry, "mutable_loan_data", [u32(loanId)]);
        const defaulted = await until("the API to show the loan closed", async () => ((await api.entry())?.onchain_status === "Closed" ? api.defaulted() : undefined));
        const detail = await api.financials();
        recorded["risk.close"] = {
          chain: { status: m.status[0], reason: m.closure_reason[0], writtenDown: m.written_down.toString(), outstanding: outstanding.toString() },
          debtSupply: (await chain<bigint>(debtSac, "balance", [addr(w.capital.publicKey())])).toString(),
          api: { detail: [detail.status, detail.onchain_status], defaulted, defaultedBefore: (recorded["risk.default"] as Entry).api.attention[0] },
        };
      },
    },
  ],
  checks: [
    ...riskChecks("stellar"),
    ...recoveryChecks,
    check("stellar.risk.stale-record", "A not_on_chain record of the vault whose sequence number is already consumed raises no pending warning, and the next transaction goes through (#3041)", (r) => {
      const d = need(r, "risk.staleRecord");
      return verdict(d.stillPending && d.whileLive !== null && d.afterConsumed === null, JSON.stringify(d));
    }),
  ],
};

export default journey;
