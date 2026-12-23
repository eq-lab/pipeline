// EVM trustee journey: every Arbitrum One row of the trustee inventories (#2838, #2839, #2840), clicked in the trustee app and signed by the Fordefi stand-in on anvil; see docs/e2e.md "EVM trustee journey".

import { createHash, randomBytes } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { parseAbi, toHex, type Address, type Hex } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import type { Journey, Recorded } from "../lib/journey";
import { anvil, EVM_CHAIN, evmWorld, read, send, views, type EvmWorld } from "../lib/evm-world";
import { byVault, vaultKeyVar, type EvmVault } from "../lib/env";
import { FORDEFI } from "../lib/fordefi";
import { EVM_CHAIN_ID } from "../lib/guard";
import { http, ok, trusteeSession, until } from "../lib/stellar-world";
import { TrusteeUi, type SignedCall } from "../lib/trustee-ui";
import { minterRecoveryAbi } from "../../../packages/wallet-connect/src/evm/contracts/minter";
import { stakedPlusdAbi } from "../../../packages/frontend/src/wallet/evm/abis/stakedPlusd";
import loan, { abi, chain, CLOSURE, events, ids, role, STATUS, submitLoan } from "./evm-loan";
import { check, need, same, units, verdict } from "./stellar-lp";

const ORIGINATE = ["submit and approve", "draw", "deal tokens", "wire in and disburse"];
const OFFTAKER_PRICE = units("1100", 6);
const seedAbi = parseAbi([
  "function allow(address user)",
  "function requestWireOut(uint256 amount) returns (uint256)",
  "function maxDeposit(address receiver) view returns (uint256)",
  "function transfer(address to, uint256 amount) returns (bool)",
  "function amendEconomics(uint256 loanId, uint32 newRate, uint64 newMaturityTimestamp)",
]);
const yieldAbi = parseAbi(["function setYieldCustodians(address source, address destination)", "event YieldBooked(uint256 indexed epoch, uint256 amount)"]);

/** The rows by inventory, as docs/frontend/trustee-flows.md lists them, with the function each must send. */
const ROWS = {
  council: {
    draw: "drawLoan(string,(bytes32,uint256,uint256,uint256,uint256,uint32,uint64,uint64))",
    registerDeal: "registerDeal(uint256)",
    rollover: "rollover(uint256,uint32,uint64)",
    setDefault: "setDefault(uint256)",
    amendEconomics: "amendEconomics(uint256,uint32,uint64)",
    adjustInterest: "adjustInterest(uint256,int256,bytes32)",
    writeDown: "writeDown(uint256,uint256)",
    closeDefaulted: "closeDefaulted(uint256,uint8)",
    cure: "cure(uint256)",
    setTerms: "setTerms(uint256,(uint32,uint32,uint32,uint64,uint64,uint8,uint64,uint32,uint32,uint64,uint64,uint32,uint32,uint64,uint64))",
    resolveFlag: "resolveFlag(uint256,uint256,uint8,bytes32)",
    releaseWithConsent: "releaseWithConsent(uint256,bytes32)",
    setInspectors: "setInspectors(address[])",
    reverseRepay: "reverseRepay(uint256,uint256,bytes32)",
  },
  security: {
    register: "register(uint256,uint256,(uint8,uint8,uint256,uint256,(uint8,string,string,bytes32,bytes32,(uint8,string),(uint8,bytes32)[])))",
    perfect: "perfect(uint256,bytes32)",
    handover: "handover(uint256,uint256,bytes32)",
    attest: "attest(uint256)",
    addDoc: "addDoc(uint256,uint8,bytes32)",
    release: "release(uint256,bytes32)",
    reportMandateBreach: "reportMandateBreach(uint256,bytes32)",
    startEnforcement: "startEnforcement(uint256)",
    markEnforced: "markEnforced(uint256,bytes32)",
    recordInspection: "recordInspection(uint256,(address,uint8,uint64,uint256,uint256,bytes32,bytes32,string,string))",
  },
  cash: {
    recordWireIn: "recordWireIn(address,uint256,uint64,bytes32)",
    repay: "repay(uint256,(uint256,uint256,uint256,uint256,uint256,uint256,uint256),uint64,bytes32,uint256)",
    disburse: "disburse(uint256,uint256,uint64,bytes32)",
    updateLifecycle: "updateMutable(uint256,uint8,string)",
    closeLoan: "closeLoan(uint256,uint8)",
    settleWireOut: "settleWireOut(uint256,uint256,uint64,bytes32)",
    cancelWireOut: "cancelWireOut(uint256)",
    assignWireIn: "assignWireIn(uint256,address)",
    returnWireIn: "returnWireIn(uint256,bytes32)",
    openRamp: "openRamp(uint8,uint256,bytes32)",
    closeRamp: "closeRamp(uint256,uint256,bytes32)",
    recordExpense: "recordExpense(uint256,uint64,bytes32)",
  },
} as const;
type Inventory = keyof typeof ROWS;

let w: EvmWorld;
let ui: TrusteeUi;
let vaults: Record<EvmVault, Address>;
let token: string;
let lpId: number;
let loanId = 0n;
let handedOver: string;
const ref = (what: string) => `E2E-${what}-${randomBytes(4).toString("hex")}`;
const hash = (what: string) => createHash("sha256").update(ref(what)).digest("hex");
const bytes32 = (what: string): Hex => `0x${hash(what)}`;
const now = () => BigInt(Math.floor(Date.now() / 1000));
const inDays = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);
const of = (path: string, id = loanId) => `${path}/${id}?chain=${EVM_CHAIN_ID}`;
const statusOf = async (id: bigint) => STATUS[(await chain<Record<string, any>>(ids().reader, "mutableLoanData", [id])).status];

/** Clicks through one inventory row and records the call the stand-in signed for it. */
async function row<I extends Inventory>(recorded: Recorded, inventory: I, name: keyof (typeof ROWS)[I] & string, act: () => Promise<unknown>): Promise<void> {
  const done = ((recorded["evm.trustee.rows"] ??= {}) as Record<string, SignedCall>);
  done[`${inventory}.${name}`] = await ui.signed(ROWS[inventory][name] as string, act);
}

/** What the API recorded for a signed call; the worker turns it `executed` once it finds the transaction on chain. */
async function record({ call, vault, hash }: SignedCall) {
  const { items } = ok(await http("GET", `/v1/trustee-transactions?hash=${hash}&${EVM_CHAIN}`, { token }), "trustee transactions") as { items: { status: string; vault_address: string }[] };
  return { call, hash, records: items.length, status: items[0]?.status ?? null, vault: items[0]?.vault_address?.toLowerCase() === vault.toLowerCase() };
}

/** A Risk Council button, with its confirmation where the page asks for one. */
async function council(prefix: string, confirm = false): Promise<void> {
  await ui.click(`${prefix}-button`);
  if (confirm) await ui.click(`${prefix}-confirm-dialog-confirm`);
}

/** The trustee's vault on another role's action: the page refuses it and names the vault; on the same page the role's own vault is let through. */
async function switched(recorded: Recorded, notice: string, control: string, to: Address): Promise<void> {
  const refusal = ui.id(notice).filter({ hasText: "Connected wallet:" });
  await refusal.waitFor();
  const seen = { notice: await refusal.innerText(), disabled: await ui.id(control).isDisabled() };
  await ui.switchTo(to);
  await refusal.waitFor({ state: "detached" });
  await ui.page.locator(`[data-testid="${control}"]:enabled`).waitFor();
  ((recorded["evm.trustee.switched"] ??= {}) as Record<string, unknown>)[control] = seen;
}

/** The Security agent section: picks the action, fills its fields and submits; returns once the page reports the result. */
async function agent(action: string, fields: Record<string, string>): Promise<void> {
  await ui.select("agent-action", action);
  for (const [field, value] of Object.entries(fields)) await ui.fill(`agent-${field}`, value);
  await ui.click("agent-submit");
  await ui.id("agent-result").waitFor();
}

async function register(recorded: Recorded, lotId: string): Promise<string> {
  await row(recorded, "security", "register", () =>
    agent("register", {
      "lot-id": lotId,
      commodity: "Gold",
      quantity: "1",
      region: "CH",
      "control-reference": "E2E CM",
      "site-hash": hash("site"),
      "release-condition": hash("condition"),
      "register-doc-hash": hash("receipt"),
    }),
  );
  const id = /Record #(\d+)/.exec(await ui.id("agent-result").innerText())?.[1];
  if (!id) throw new Error("the app shows no id for the registered record");
  return id;
}

/** A Performing loan by the loan journey's own steps, on a scratch record: its figures stay as they are. */
async function originate(ctx: Parameters<Journey["steps"][number]["run"]>[0]): Promise<bigint> {
  const scratch: Record<string, any> = {};
  for (const s of loan.steps.filter((x) => ORIGINATE.includes(x.name))) await s.run({ ...ctx, recorded: scratch });
  return BigInt(scratch["evm.loan.draw"].loanId);
}

const journey: Journey = {
  chain: "evm",
  name: "trustee",
  steps: [
    {
      name: "world",
      run: async (ctx) => {
        await loan.steps[0].run(ctx);
        w = await evmWorld(ctx.tag, ctx.recorded);
        // The LP receives wires and requests wire-outs; its KYC is the LP journey's subject, so the whitelist manager allows it here.
        if (!(await read<boolean>(w.whitelist, "isAllowed", [w.lp.address]))) await send(role("WhitelistManager"), w.whitelist, seedAbi, "allow", [w.lp.address]);
        // The risk journey's write-down empties the vault under the LP's shares, and an impaired vault refuses the stake of a wire: the LP refills it.
        const { vault: staked } = ids();
        if ((await read<bigint>(staked, "maxDeposit", [w.lp.address], seedAbi)) === 0n) await send(w.lp, w.plusd, seedAbi, "transfer", [staked, units("100", 6)]);
        lpId = ok(await http("GET", "/v1/lps/me", { token: w.lpToken }), "own LP").id;
        vaults = byVault((v) => privateKeyToAccount(w.env[vaultKeyVar(v)] as Hex).address);
        const session = await trusteeSession(ctx.tag, undefined, FORDEFI.trustee, FORDEFI.riskCouncil, FORDEFI.cashReporter, FORDEFI.securityAgent, FORDEFI.inspectionOperator);
        token = session.token;
        ui = await TrusteeUi.open(ctx.tag, session, vaults.TRUSTEE);
      },
    },
    {
      name: "wires",
      run: async ({ recorded }) => {
        const { minter, vault: staked } = ids();
        await ui.go(`/lp-counterparties/${lpId}`, vaults.CASH_REPORTER);
        await ui.page.getByRole("button", { name: "Record deposit" }).click();
        await ui.page.locator("#lp-deposit-amount").fill("5000");
        await ui.page.locator("#lp-deposit-reference").fill(ref("wire"));
        await ui.page.getByRole("dialog").getByRole("button", { name: "Record deposit" }).click();
        await ui.page.getByRole("button", { name: "Mint PLUSD" }).click();
        await row(recorded, "cash", "recordWireIn", () => ui.click("lp-mint-confirm-submit"));

        const escrow = () => send<bigint>(role("MintCaller"), minter, abi, "recordWireIn", [minter, units("100", 6), now(), bytes32("escrow")]);
        const [assigned, returned] = [await escrow(), await escrow()];
        await ui.go("/cash-management?tab=escrow", vaults.TRUSTEE);
        await ui.click(`escrow-row-${assigned}-assign`);
        await ui.select("escrow-assign-lp", String(lpId));
        await row(recorded, "cash", "assignWireIn", () => ui.click("escrow-assign-confirm"));
        await ui.id("escrow-result").waitFor();
        await ui.click(`escrow-row-${returned}-return`);
        await ui.fill("escrow-return-reference", ref("return"));
        await row(recorded, "cash", "returnWireIn", () => ui.click("escrow-return-confirm"));

        const amount = units("50", 6);
        await send(w.lp, staked, stakedPlusdAbi, "redeem", [await read<bigint>(staked, "balanceOf", [w.lp.address]), w.lp.address, w.lp.address]);
        await send(w.lp, w.plusd, views, "approve", [minter, 2n * amount]);
        const wireOut = () => send<bigint>(w.lp, minter, seedAbi, "requestWireOut", [amount]);
        const [settled, cancelled] = [await wireOut(), await wireOut()];
        await ui.go("/cash-management?tab=wireouts", vaults.TRUSTEE);
        await ui.click(`wireout-row-${settled}-settle`);
        await ui.fill("wireout-settle-reference", ref("settle"));
        await row(recorded, "cash", "settleWireOut", () => ui.click("wireout-settle-confirm"));
        await ui.id("wireout-result").waitFor();
        await ui.click(`wireout-row-${cancelled}-cancel`);
        await row(recorded, "cash", "cancelWireOut", () => ui.click("wireout-cancel-confirm"));
      },
    },
    {
      name: "originate",
      run: async ({ tag, recorded }) => {
        const { id } = await submitLoan(tag);
        await ui.go(`/origination/${id}`, vaults.RISK_COUNCIL);
        await ui.click("origination-detail-approve");
        await row(recorded, "council", "draw", () => ui.click("approve-mint-confirm"));
        loanId = (await chain<bigint>(ids().reader, "nextLoanId")) - 1n;
        await until("the loan book to list the drawn loan", async () => {
          const { loans } = ok(await http("GET", `/v1/loan-book?${EVM_CHAIN}`), "loan book") as { loans: { loan_id: string }[] };
          return loans.some((l) => l.loan_id === String(loanId)) || undefined;
        });
        await ui.go(of("/loans"), vaults.TRUSTEE);
        await row(recorded, "council", "registerDeal", () => ui.click("register-debt-token-button"));
        await ui.id("register-debt-token").waitFor({ state: "detached" });
        await ui.click("loan-detail-disburse-button");
        await ui.fill("disburse-amount", "800");
        await ui.fill("disburse-reference", ref("disburse"));
        await row(recorded, "cash", "disburse", () => ui.click("disburse-confirm"));
        await ui.id("loan-detail-disburse-result").waitFor();
        await ui.click("loan-detail-complete-disbursement");
        await ui.click("disbursement-confirm-submit");
        await ui.id("disbursement-confirm-dialog").waitFor({ state: "detached" });
      },
    },
    {
      name: "security",
      run: async ({ recorded }) => {
        const { security } = ids();
        await ui.go(of("/risk-council/security"), vaults.RISK_COUNCIL);
        const terms = { advanceRatio: "70", marginCallRatio: "85", defaultRatio: "120", curePeriod: "7", priceStaleAfter: "0", gracePeriod: "0", defaultRate: "0", originatorFeeRate: "0", attestationInterval: "0", inspectionInterval: "0", tolerance: "0", gradeTolerance: "0" };
        for (const [key, value] of Object.entries(terms)) await ui.fill(`risk-council-security-terms-${key}`, value);
        await ui.select("risk-council-security-terms-paymentTerm", "Lc");
        await row(recorded, "council", "setTerms", () => council("risk-council-security-terms"));
        await ui.go("/risk-council/inspectors", vaults.RISK_COUNCIL);
        // A new company each time: the page refuses a panel that does not change, so the journey could not run twice on one stack.
        const inspector = privateKeyToAccount(generatePrivateKey()).address;
        await ui.fill("risk-council-inspectors-draft", inspector);
        await ui.click("risk-council-inspectors-add");
        await row(recorded, "council", "setInspectors", () => council("risk-council-inspectors"));

        await until("the API to serve the loan's terms", async () => (ok(await http("GET", `/v1/loan-book/${loanId}/security?${EVM_CHAIN}`, { token }), "loan security").terms ? true : undefined));
        await ui.go(of("/loans"), vaults.TRUSTEE);
        await switched(recorded, "security-agent-no-role", "agent-lot-id", vaults.SECURITY_AGENT);
        const first = await register(recorded, "0");
        const { record } = await chain<{ record: { lotId: bigint } }>(ids().securityReader, "record", [BigInt(first)]);
        handedOver = await register(recorded, String(record.lotId));
        await row(recorded, "security", "perfect", () => agent("perfect", { "record-id": first, hash: hash("perfection") }));
        await row(recorded, "security", "attest", () => agent("attest", { "record-id": first }));
        await row(recorded, "security", "addDoc", () => agent("add_doc", { "record-id": first, hash: hash("doc") }));
        await row(recorded, "security", "handover", () => agent("handover", { "record-id": first, "to-record-id": handedOver, hash: hash("handover") }));
        await row(recorded, "security", "reportMandateBreach", () => agent("report_mandate_breach", { hash: hash("breach") }));
        const pending = await register(recorded, "0");
        await row(recorded, "security", "release", () => agent("release", { "record-id": pending, hash: hash("release") }));
        const consented = await register(recorded, "0");

        await until("the API to serve the last record", async () => (ok(await http("GET", `/v1/loan-book/${loanId}/security?${EVM_CHAIN}`, { token }), "loan security").records as { record_id: string }[]).some((r) => r.record_id === consented) || undefined);
        await ui.go(of("/loans"), vaults.INSPECTION_OPERATOR);
        await ui.page.locator(`[data-record-id="${handedOver}"]`).getByTestId("loan-detail-enter-inspection").click();
        await ui.select("inspection-inspector", inspector);
        await ui.select("inspection-kind", "StockCount");
        await ui.fill("inspection-date", inDays(0));
        await ui.fill("inspection-quantity", "0.5");
        await ui.fill("inspection-certificate-no", ref("certificate"));
        await ui.fill("inspection-certificate-hash", hash("certificate"));
        await row(recorded, "security", "recordInspection", () => ui.click("inspection-confirm"));

        await until("the API to serve the flag", async () => (ok(await http("GET", `/v1/loan-book/${loanId}/security?${EVM_CHAIN}`, { token }), "loan security").records as { flagged_by: string | null }[]).some((r) => r.flagged_by !== null) || undefined);
        await ui.go(of("/risk-council/security"), vaults.RISK_COUNCIL);
        const flag = `risk-council-security-flag-${handedOver}`;
        await ui.click(`${flag}-outcome-Accepted`);
        await ui.fill(`${flag}-reason`, "E2E variance explained");
        await row(recorded, "council", "resolveFlag", () => council(flag));
        await ui.go(of("/risk-council/security"), vaults.RISK_COUNCIL);
        await ui.select("risk-council-security-release-record", consented);
        await ui.fill("risk-council-security-release-consent", "E2E lenders' consent");
        await row(recorded, "council", "releaseWithConsent", () => council("risk-council-security-release", true));
        recorded["evm.trustee.security"] = { flaggedBy: String((await chain<{ record: { flaggedBy: bigint } }>(ids().securityReader, "record", [BigInt(handedOver)])).record.flaggedBy), registry: security };
      },
    },
    {
      name: "economics and default",
      run: async ({ recorded }) => {
        const { registry, reader } = ids();
        const status = async (expected: string) =>
          until(`the API to show loan ${loanId} ${expected}`, async () => {
            const { loans } = ok(await http("GET", `/v1/loan-book?${EVM_CHAIN}`), "loan book") as { loans: { loan_id: string; onchain_status: string }[] };
            return loans.find((l) => l.loan_id === String(loanId))?.onchain_status === expected || undefined;
          });
        await status("Performing");
        await ui.go(of("/risk-council/reterm"), vaults.RISK_COUNCIL);
        await ui.fill("risk-council-reterm-rate", "13");
        await ui.fill("risk-council-reterm-maturity-input", inDays(120));
        await row(recorded, "council", "amendEconomics", () => council("risk-council-reterm-amend"));
        await ui.go(of("/risk-council/reterm"), vaults.RISK_COUNCIL);
        await ui.fill("risk-council-reterm-delta", "1.5");
        await ui.fill("risk-council-reterm-reason", "E2E adjustment");
        await row(recorded, "council", "adjustInterest", () => council("risk-council-reterm-adjust"));

        await ui.go(of("/loans"), vaults.TRUSTEE);
        await ui.click("loan-detail-action-Update lifecycle");
        await ui.select("update-lifecycle-status", "WatchList");
        await row(recorded, "cash", "updateLifecycle", () => ui.click("update-lifecycle-submit"));
        const escalate = async () => {
          await ui.go(of("/risk-council/escalate"), vaults.RISK_COUNCIL);
          await row(recorded, "council", "setDefault", () => council("risk-council-escalate", true));
          await status("Default");
        };
        await status("WatchList");
        await ui.go(of("/risk-council/escalate"), vaults.TRUSTEE);
        await switched(recorded, "risk-council-escalate-role", "risk-council-escalate-button", vaults.RISK_COUNCIL);
        await escalate();
        await ui.go(of("/risk-council/writedown"), vaults.RISK_COUNCIL);
        await row(recorded, "council", "cure", () => council("risk-council-writedown-cure"));
        await status("WatchList");
        // The app refuses to send the same call again while the first one is unconfirmed (submit-once).
        const first = (need(recorded, "evm.trustee.rows") as Record<string, SignedCall>)["council.setDefault"];
        await until("the API to confirm the first default", async () => (await record(first)).status === "executed" || undefined);
        await escalate();

        await ui.go(of("/loans"), vaults.SECURITY_AGENT);
        await row(recorded, "security", "startEnforcement", () => agent("start_enforcement", { "record-id": handedOver }));
        await row(recorded, "security", "markEnforced", () => agent("mark_enforced", { "record-id": handedOver, hash: hash("proceeds") }));

        await ui.go(of("/risk-council/writedown"), vaults.RISK_COUNCIL);
        await row(recorded, "council", "writeDown", () => council("risk-council-writedown-writedown"));
        await ui.go(of("/risk-council/writedown"), vaults.RISK_COUNCIL);
        await ui.click("risk-council-writedown-reason-Default");
        await row(recorded, "council", "closeDefaulted", () => council("risk-council-writedown-close"));
        const m = await chain<Record<string, any>>(reader, "mutableLoanData", [loanId]);
        recorded["evm.trustee.defaulted"] = {
          status: STATUS[m.status],
          reason: CLOSURE[m.closureReason],
          rate: m.currentRate,
          outstanding: String((await chain<Record<string, any>>(registry, "loanMoney", [loanId])).outstanding),
          adjustment: String(m.interestAdjustment),
        };
      },
    },
    {
      name: "reverse, repay and close",
      run: async (ctx) => {
        const { recorded } = ctx;
        const { minter, registry } = ids();
        const id = await originate(ctx);
        // The app never books this split; the recovery exists for a repayment whose principal went to equity.
        const split = { offtakerReceived: OFFTAKER_PRICE, seniorPrincipalRepaid: 0n, seniorInterest: 0n, equityDistributed: OFFTAKER_PRICE, mgmtFee: 0n, perfFee: 0n, oetAlloc: 0n };
        // The app splits the corrected repayment as of this value date: at the disbursement's own second the principal is out and no interest has accrued.
        const { timestamp } = await anvil.getBlock();
        await send(role("MintCaller"), minter, minterRecoveryAbi, "repay", [id, split, timestamp, bytes32("split"), 0n]);
        await until("the API to show nothing left to collect", async () => Number(ok(await http("GET", `/v1/loan-book/${id}/financials?${EVM_CHAIN}`, { token }), "financials").offtaker_outstanding) === 0 || undefined);
        await ui.go(of("/loans", id), vaults.RISK_COUNCIL);
        await ui.click("loan-detail-open-recovery");
        await row(recorded, "council", "reverseRepay", () => ui.click("repayment-recovery-reverse"));
        await ui.click("repayment-recovery-close");
        await ui.switchTo(vaults.CASH_REPORTER);
        await ui.click("loan-detail-open-recovery");
        await row(recorded, "cash", "repay", () => ui.click("repayment-recovery-record"));
        await ui.id("repayment-recovery-hash").waitFor();
        const outstanding = String((await chain<Record<string, any>>(registry, "loanMoney", [id])).outstanding);
        await until("the API to show the loan repaid", async () => {
          const { loans } = ok(await http("GET", `/v1/loan-book?${EVM_CHAIN}`), "loan book") as { loans: { loan_id: string; senior_outstanding: string }[] };
          return Number(loans.find((l) => l.loan_id === String(id))?.senior_outstanding) === 0 || undefined;
        });
        await ui.go(`/loans/${id}/record-repayment?chain=${EVM_CHAIN_ID}`, vaults.TRUSTEE);
        await row(recorded, "cash", "closeLoan", () => ui.click("record-repayment-close-submit"));
        recorded["evm.trustee.repaid"] = { outstanding, status: await statusOf(id) };
      },
    },
    {
      name: "repay with interest and close",
      run: async (ctx) => {
        const id = await originate(ctx);
        const query = `${EVM_CHAIN}&amount=${OFFTAKER_PRICE}`;
        await until("interest to accrue", async () => BigInt(ok(await http("GET", `/v1/loan-book/${id}/waterfall?${query}`, { token }), "waterfall").senior_coupon_net) > 0n || undefined);
        const page = `/loans/${id}/record-repayment?chain=${EVM_CHAIN_ID}`;
        const financials = async () => ok(await http("GET", `/v1/loan-book/${id}/financials?${EVM_CHAIN}`, { token }), "financials");
        await ui.go(page, vaults.CASH_REPORTER);
        await ui.page.locator('[data-testid="record-repayment-submit"]:enabled').waitFor();
        // The app simulates the call in anvil's latest block, still the disbursement's: without a new block the registry has accrued nothing and refuses the interest.
        await anvil.request({ method: "evm_mine" } as never);
        await ui.signed(ROWS.cash.repay, () => ui.click("record-repayment-submit"));
        await until("the API to show the loan repaid", async () => Number((await financials()).offtaker_outstanding) === 0 || undefined);
        await ui.go(page, vaults.TRUSTEE);
        await ui.signed(ROWS.cash.closeLoan, () => ui.click("record-repayment-close-submit"));
        const api = await until("the API to show the loan closed", async () => {
          const f = await financials();
          return f.onchain_status === "Closed" ? f : undefined;
        });
        const [paid] = await events(ids().registry, "PaymentRecorded", { loanId: id });
        ctx.recorded["evm.trustee.interest"] = { id: String(id), interest: String(paid.repayment.seniorInterest), status: await statusOf(id), api: { interest: api.interest, status: api.onchain_status } };
      },
    },
    {
      name: "rollover",
      run: async (ctx) => {
        const { registry, reader } = ids();
        const id = await originate(ctx);
        await send(role("LoanRegistryManager"), registry, seedAbi, "amendEconomics", [id, 120_000, now() + 3n]);
        await sleep(4_000);
        await until("the API to show the loan past due", async () => {
          const { loans } = ok(await http("GET", `/v1/loan-book?${EVM_CHAIN}`), "loan book") as { loans: { loan_id: string; status: string }[] };
          return loans.find((l) => l.loan_id === String(id))?.status === "Past Due" || undefined;
        });
        await ui.go(of("/loans", id), vaults.RISK_COUNCIL);
        await ui.click("loan-detail-rollover-action");
        await ui.fill("rollover-rate", "14");
        await ui.fill("rollover-maturity", inDays(60));
        await row(ctx.recorded, "council", "rollover", () => ui.click("rollover-submit"));
        const m = await chain<Record<string, any>>(reader, "mutableLoanData", [id]);
        ctx.recorded["evm.trustee.rolled"] = { rate: m.currentRate, matured: m.currentMaturityTimestamp <= now() };
      },
    },
    {
      name: "conversions",
      run: async ({ recorded }) => {
        await ui.go("/cash-management?tab=onofframp", vaults.TRUSTEE);
        await ui.click("conversion-open");
        await ui.click("conversion-direction-BankToUsdc");
        await ui.fill("conversion-open-amount", "20");
        await ui.fill("conversion-open-reference", ref("ramp"));
        await row(recorded, "cash", "openRamp", () => ui.click("conversion-open-confirm"));
        await ui.id("conversion-result").waitFor();
        await ui.go("/cash-management?tab=onofframp", vaults.TRUSTEE);
        await ui.page.locator('[data-testid^="ramp-row-"][data-testid$="-close"]:enabled').first().click();
        await ui.fill("conversion-close-received", "20");
        await ui.fill("conversion-close-reference", ref("ramp-close"));
        await row(recorded, "cash", "closeRamp", () => ui.click("conversion-close-confirm"));
        await ui.go("/cash-management?tab=onofframp", vaults.TRUSTEE);
        await ui.click("expense-open");
        await ui.fill("expense-amount", "5");
        await ui.fill("expense-reference", ref("expense"));
        await row(recorded, "cash", "recordExpense", () => ui.click("expense-confirm"));
      },
    },
    {
      name: "book income",
      run: async (ctx) => {
        const { minter } = ids();
        const amount = units("25", 6);
        const dashboard = async () => units(String(ok(await http("GET", `/v1/dashboard/summary?${EVM_CHAIN}`), "dashboard").cumulative_yield_total), 6);
        const open = "cash-management-income-open";
        const tab = "/cash-management?tab=income";
        await ui.go(tab, vaults.CASH_REPORTER);
        await ui.page.getByText("Yield wallets are not configured.").waitFor();
        const unset = { disabled: await ui.id(open).isDisabled() };
        const admin = role("AccessManagerOwner");
        await send(admin, minter, yieldAbi, "setYieldCustodians", [w.custodian, w.capital]);
        await anvil.request({ method: "anvil_dealERC20", params: [w.custodian, w.usdc, toHex((await read<bigint>(w.usdc, "balanceOf", [w.custodian])) + amount)] } as never);
        await send(w.custodian, w.usdc, views, "approve", [minter, amount]);

        // Logins without the Cash reporter role, on the same configured page.
        const others: Record<string, number> = {};
        for (const [who, operator, vault] of [["trustee", FORDEFI.trustee, vaults.TRUSTEE], ["riskCouncil", FORDEFI.riskCouncil, vaults.RISK_COUNCIL]] as const) {
          const other = await TrusteeUi.open(ctx.tag, await trusteeSession(ctx.tag, undefined, operator), vault);
          await other.go(tab, vault);
          await other.id("cash-management-income-chain").waitFor();
          others[who] = await other.id(open).count();
          await other.close();
        }

        const before = await dashboard();
        const from = await anvil.getBlockNumber({ cacheTime: 0 });
        await ui.go(tab, vaults.CASH_REPORTER);
        await ui.click(open);
        await ui.fill("cash-management-income-amount", "25");
        const signed = await ui.signed("mintYield(uint256)", () => ui.click("cash-management-income-submit"));
        const booked = await anvil.getContractEvents({ address: minter, abi: yieldAbi, eventName: "YieldBooked", fromBlock: from });
        const after = await until("the dashboard yield to count the booking", async () => {
          const total = await dashboard();
          return total !== before ? total : undefined;
        }).catch(dashboard);
        const { id } = need(ctx.recorded, "evm.trustee.interest");
        const loanYield = ok(await http("GET", `/v1/loan-book/${id}/financials?${EVM_CHAIN}`, { token }), "financials");
        ctx.recorded["evm.trustee.income"] = {
          unset,
          others,
          hash: signed.hash,
          amount: String(amount),
          booked: booked.map((e) => String(e.args.amount)),
          dashboard: { before: String(before), after: String(after) },
          loan: { interest: loanYield.interest, minted: loanYield.minted_yield, notMinted: loanYield.not_minted_yield },
        };
      },
    },
    {
      name: "records",
      run: async ({ recorded }) => {
        const calls = Object.values(need(recorded, "evm.trustee.rows")) as SignedCall[];
        recorded["evm.trustee.recorded"] = await until("the API to confirm every recorded transaction", async () => {
          const found = await Promise.all(calls.map(record));
          return found.every((f) => f.status === "executed") ? found : undefined;
        }).catch((e: unknown) => ({ error: String(e) }));
        await ui.close();
      },
    },
  ],
  checks: [],
};

const signedAll = (inventory: Inventory) => (r: Recorded) => {
  const done = need(r, "evm.trustee.rows") as Record<string, SignedCall>;
  const missing = Object.entries(ROWS[inventory]).filter(([name, call]) => done[`${inventory}.${name}`]?.call !== call);
  return verdict(missing.length === 0, missing.length ? `not signed: ${missing.map(([name]) => name).join(", ")}` : `${Object.keys(ROWS[inventory]).length} rows signed`);
};

journey.checks = [
  check("evm.trustee.risk-council", "Every Risk Council action of the Arbitrum One inventory (#2838) goes from the trustee app through the Fordefi stand-in and succeeds on anvil", signedAll("council")),
  check("evm.trustee.security-agent", "Every Security agent and inspection action of the inventory (#2839) goes from the trustee app through the Fordefi stand-in and succeeds on anvil", signedAll("security")),
  check("evm.trustee.cash", "Every cash reporter and trustee cash action of the inventory (#2840) goes from the trustee app through the Fordefi stand-in and succeeds on anvil", signedAll("cash")),
  check("evm.trustee.vaults", "The trustee's vault is refused the Security agent's and the Risk Council's action in the app, and after a vault switch on the same page the role's own vault is let through", (r) => {
    const seen = need(r, "evm.trustee.switched") as Record<string, { disabled: boolean }>;
    return verdict(["agent-lot-id", "risk-council-escalate-button"].every((control) => seen[control]?.disabled), JSON.stringify(seen));
  }),
  check("evm.trustee.chain-state", "The contracts end in the state the pages asked for: flag cleared, one loan written down and closed as defaulted, one repaid and closed, one rolled over", (r) => {
    const [d, p, o, s] = ["defaulted", "repaid", "rolled", "security"].map((k) => need(r, `evm.trustee.${k}`));
    const good = d.status === "Closed" && d.reason === "Default" && d.rate === 130_000 && d.outstanding === "0" && d.adjustment === "1500000" && p.outstanding === "0" && p.status === "Closed" && o.rate === 140_000 && !o.matured && s.flaggedBy === "0";
    return verdict(good, JSON.stringify({ d, p, o, s }));
  }),
  check("evm.trustee.interest-closed", "A loan repaid in full with interest on the Record repayment page is closed there: the recorded interest is above 0 and the loan is Closed on chain and in the API", (r) => {
    const i = need(r, "evm.trustee.interest");
    return verdict(BigInt(i.interest) > 0n && same("interest", i.api.interest, i.interest).ok && i.status === "Closed" && i.api.status === "Closed", JSON.stringify(i));
  }),
  check("evm.trustee.book-income", "Book income is disabled while the yield custodians are unset and hidden from trustee-only and Risk Council-only logins; once configured and funded it calls mintYield, which emits YieldBooked (#3048)", (r) => {
    const i = need(r, "evm.trustee.income");
    return verdict(i.unset.disabled && i.others.trustee === 0 && i.others.riskCouncil === 0 && i.booked.join() === i.amount, JSON.stringify(i));
  }),
  check("evm.trustee.yield-booked", "The booked amount is counted in the dashboard cumulative_yield_total, and an EVM loan's financials show its interest with nothing left unminted (#3049)", (r) => {
    const i = need(r, "evm.trustee.income");
    const counted = BigInt(i.dashboard.after) - BigInt(i.dashboard.before) === BigInt(i.amount);
    return verdict(counted && units(String(i.loan.interest), 6) > 0n && units(String(i.loan.notMinted), 6) === 0n, JSON.stringify(i));
  }),
  check("evm.trustee.recorded", "The API holds one record per signed call, from the vault that signed it, and confirms it on chain", (r) => {
    const found = need(r, "evm.trustee.recorded");
    return verdict(Array.isArray(found) && found.every((f) => f.records === 1 && f.vault && f.status === "executed"), JSON.stringify(found));
  }),
];

export default journey;
