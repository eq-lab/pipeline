// The Stellar risk journey's recovery of a defaulted loan: repay in Default up to the API's limit (#3031) and the LP's pocket claim through the LP app's contract calls (#3045); see docs/e2e.md "Risk Council".

import { randomBytes } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { TransactionBuilder } from "@stellar/stellar-sdk";
import type { Check, JourneyContext } from "../lib/journey";
import { PORTS } from "../lib/env";
import { STANDALONE_PASSPHRASE } from "../lib/guard";
import { addr, invoke, Keypair, read, stackKey } from "../lib/stellar";
import { CHAIN, http, ok, until, type World } from "../lib/stellar-world";
import { encodeRepayArgs } from "../../../packages/wallet-connect/src/stellar/contracts/minter";
import { claimPocket, readPocket, readPocketClaimable, readPocketClaimed } from "../../../packages/wallet-connect/src/stellar/contracts/pocket";
import { encodeRiskCouncilArgs } from "../../../packages/wallet-connect/src/stellar/contracts/riskCouncil";
import { u32 } from "../../../packages/wallet-connect/src/stellar/contracts/scval";
import { pocketBalance } from "../../../packages/wallet-connect/src/pocketBalance";
import { chain, execute, ids } from "./stellar-loan";
import { check, need, verdict } from "./stellar-lp";

const NET = { rpcUrl: `http://localhost:${PORTS.stellar}/rpc`, networkPassphrase: STANDALONE_PASSPHRASE };
const ONE_USD = 10_000_000n;

type Entry = Record<string, any>;

/** Defaults the loan while the LP stakes, repays it in full from the API's split, claims the LP's pocket and closes the loan. */
export async function recoverDefaulted({ tag, recorded }: JourneyContext, w: World, council: Keypair, loanId: number): Promise<void> {
  const { registry, minter } = ids();
  const trustee = stackKey(tag, "trustee");
  const holder = w.lp.publicKey();
  const pocket = { ...NET, pocketId: w.env.VITE_STELLAR_POCKET_ID, loanId };
  const money = () => chain<Entry>(registry, "loan_money", [u32(loanId)]);
  const waterfall = (amount: bigint) => http("GET", `/v1/loan-book/${loanId}/waterfall?${CHAIN}&amount=${amount}`, { token: w.trusteeToken });

  await execute(council, registry, "set_default", encodeRiskCouncilArgs({ fn: "set_default", loanId }));
  const max = await until("the API to serve the Default limit", async () => {
    const r = await waterfall(0n);
    const limit = r.status === 200 ? (ok(r, "waterfall") as Entry).default_max_amount : null;
    return limit ? BigInt(limit) : undefined;
  });
  const split = ok(await waterfall(max), "waterfall of the Default limit") as Entry;
  const over = await waterfall(max + ONE_USD);
  const refused = { status: over.status, body: JSON.stringify(over.body) };
  // The API prices interest up to now; the registry accrues it to the latest ledger, a moment behind.
  await sleep(3_000);
  const before = await money();
  const repayment = {
    offtaker_received: max.toString(),
    senior_principal_repaid: split.senior_principal_returned,
    senior_interest: split.senior_coupon_net,
    equity_distributed: split.equity_distributed,
    mgmt_fee: split.management_fee,
    perf_fee: split.performance_fee,
    oet_alloc: split.oet_allocation,
  };
  const args = encodeRepayArgs({ caller: trustee.publicKey(), loanId, repayment, valueDate: Math.floor(Date.now() / 1000), refHash: randomBytes(32).toString("hex") });
  await invoke(trustee, minter, "repay", args);
  const outstandingAfter = ((await money()).outstanding as bigint).toString();

  const figures = async (who: string) => ({ claimable: await readPocketClaimable({ ...pocket, holder: who }), claimed: await readPocketClaimed({ ...pocket, holder: who }) });
  const plusd = () => read<bigint>(holder, w.env.CHAIN_99000001_RELAYER_STELLAR_PLUSD_SAC_ID, "balance", [addr(holder)]);
  const data = await readPocket(pocket);
  if (!data) throw new Error(`loan ${loanId} has no pocket after set_default`);
  const claimBefore = await figures(holder);
  const plusdBefore = await plusd();
  const claim = await claimPocket({
    ...pocket,
    holder,
    signTransaction: async (xdr) => {
      const tx = TransactionBuilder.fromXDR(xdr, STANDALONE_PASSPHRASE);
      tx.sign(w.lp);
      return { signedTxXdr: tx.toXDR() };
    },
  });
  recorded["risk.pocket"] = {
    released: data.releasedTotal.toString(),
    balance: String(pocketBalance(data)),
    before: claimBefore,
    paid: claim.amount,
    plusdDelta: ((await plusd()) - plusdBefore).toString(),
    after: await figures(holder),
    bystander: await figures(council.publicKey()),
  };

  await execute(council, registry, "close_defaulted", encodeRiskCouncilArgs({ fn: "close_defaulted", loanId, reason: "Default" }));
  const m = await chain<Entry>(registry, "mutable_loan_data", [u32(loanId)]);
  recorded["risk.defaultRepay"] = { max: max.toString(), outstanding: (before.outstanding as bigint).toString(), repayment, refused, outstandingAfter, closed: [m.status[0], m.closure_reason[0]] };
  await until("the API to show the recovered loan closed", async () =>
    (ok(await http("GET", `/v1/loan-book/${loanId}/financials?${CHAIN}`, { token: w.trusteeToken }), "loan financials") as Entry).onchain_status === "Closed" || undefined);
}

export const recoveryChecks: Check[] = [
  check("stellar.risk.default-repay", "A defaulted loan is repaid with the API's default_max_amount, principal plus accrued interest; the API refuses a larger amount, and close_defaulted then closes the loan (#3031)", (r) => {
    const d = need(r, "risk.defaultRepay");
    const p = d.repayment;
    const good =
      p.senior_principal_repaid === d.outstanding &&
      BigInt(p.senior_interest) > 0n &&
      BigInt(p.senior_principal_repaid) + BigInt(p.senior_interest) === BigInt(d.max) &&
      d.refused.status === 400 &&
      /loan is in Default/.test(d.refused.body) &&
      d.outstandingAfter === "0" &&
      d.closed.join() === "Closed,Default";
    return verdict(good, JSON.stringify(d));
  }),
  check("stellar.risk.default-pocket", "After a repayment in Default the pocket's balance and the staker's claimable are the released amount; the LP app's claim pays it, after which nothing is claimable; a non-holder has nothing to claim (#1758)", (r) => {
    const p = need(r, "risk.pocket");
    // The pro-rata share rounds down, so the only staker's claimable may be a unit short of the released amount.
    const short = BigInt(p.released) - BigInt(p.before.claimable);
    const good =
      BigInt(p.released) > 0n &&
      p.balance === p.released &&
      short >= 0n &&
      short <= 1n &&
      p.before.claimed === "0" &&
      p.paid === p.before.claimable &&
      p.plusdDelta === p.paid &&
      p.after.claimable === "0" &&
      p.after.claimed === p.paid &&
      p.bystander.claimable === "0";
    return verdict(good, JSON.stringify(p));
  }),
];
