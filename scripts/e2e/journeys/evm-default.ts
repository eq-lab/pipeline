// The EVM risk journey's recovery of a defaulted loan: repay in Default in the trustee app (#3031), the LP's pocket claim (#3045) and the APY after the loss (#3047); see docs/e2e.md "Risk Council".

import type { Page } from "playwright-core";
import { parseAbi, toHex, type Address, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import type { Check, JourneyContext } from "../lib/journey";
import { byVault, PORTS, vaultKeyVar } from "../lib/env";
import { anvil, EVM_CHAIN, read, send, views, type EvmWorld } from "../lib/evm-world";
import { FORDEFI } from "../lib/fordefi";
import { EVM_CHAIN_ID } from "../lib/guard";
import { http, ok, psql, trusteeSession, until } from "../lib/stellar-world";
import { chrome, TrusteeUi } from "../lib/trustee-ui";
import { E2E_EVM_ACCOUNT_STORAGE_KEY, E2E_EVM_WALLET_ID } from "../../../packages/wallet-connect/src/evm/e2eConnector";
import { pocketAbi } from "../../../packages/wallet-connect/src/evm/contracts/pocket";
import { stakedPlusdAbi } from "../../../packages/frontend/src/wallet/evm/abis/stakedPlusd";
import { depositManagerAbi } from "../../../packages/frontend/src/wallet/evm/abis/depositManager";
import { chain, CLOSURE, ids, role, STATUS, trusteeTokenOf } from "./evm-loan";
import { voucher } from "./evm-lp";
import { check, need, units, verdict } from "./stellar-lp";

const abi = parseAbi(["function allow(address user)", "function setDefault(uint256 loanId)", "function closeDefaulted(uint256 loanId, uint8 reason)"]);
/** More than the loan's senior tranche (800), so the carve-out leaves the vault a positive share price. */
const HOLDER_STAKE = units("1000", 6); // also the pinned contracts' minimum deposit
const REPAY = "repay(uint256,(uint256,uint256,uint256,uint256,uint256,uint256,uint256),uint64,bytes32,uint256)";

type Entry = Record<string, any>;
const num = async (page: Page, testId: string) => Number((await page.getByTestId(testId).innerText()).replace(/[^0-9.]/g, "") || NaN);

/** Originates a loan, lets `holder` be the only sPLUSD staker, defaults it, repays it from the trustee app, claims its pocket in the LP app and closes it. */
export async function recoverDefaulted(ctx: JourneyContext, w: EvmWorld, council: ReturnType<typeof privateKeyToAccount>, originate: () => Promise<bigint>): Promise<void> {
  const holder = privateKeyToAccount(w.env.E2E_EVM_WALLET_KEY as Hex);
  const bystander = privateKeyToAccount(w.env.E2E_EVM_BYSTANDER_KEY as Hex);
  const pocket = w.env.VITE_EVM_POCKET_ADDRESS as Address;
  const me = w.lp.address;
  const loanId = await originate();

  // The registry refuses an address it already allows: a replay on the same stack.
  if (!(await read<boolean>(w.whitelist, "isAllowed", [holder.address]))) await send(role("WhitelistManager"), w.whitelist, abi, "allow", [holder.address]);
  const shares = await read<bigint>(w.vault, "balanceOf", [me]);
  const redeemed = shares > 0n ? await send<bigint>(w.lp, w.vault, stakedPlusdAbi, "redeem", [shares, me, me]) : 0n;
  // Fresh PLUSD for the holder: the LP's own is what the trustee journey refills the vault with.
  await anvil.request({ method: "anvil_dealERC20", params: [me, w.usdc, toHex((await read<bigint>(w.usdc, "balanceOf", [me])) + HOLDER_STAKE)] } as never);
  await send(w.lp, w.usdc, views, "approve", [w.dm, HOLDER_STAKE]);
  const depositId = await send<bigint>(w.lp, w.dm, depositManagerAbi, "requestDeposit", [HOLDER_STAKE]);
  await send(w.lp, w.dm, depositManagerAbi, "claimDeposit", [depositId, (await voucher("deposits", depositId)).signature]);
  await send(w.lp, w.plusd, views, "transfer", [holder.address, HOLDER_STAKE]);
  await send(holder, w.plusd, views, "approve", [w.vault, HOLDER_STAKE]);
  await send(holder, w.vault, stakedPlusdAbi, "deposit", [HOLDER_STAKE, holder.address]);

  // /v1/stats annualises nothing under 7 days of share prices; a copy of today's price 8 days back gives it the span.
  await until("the price poller to sample the share price", async () => psql(ctx.tag, `SELECT 1 FROM share_prices WHERE chain_id = ${EVM_CHAIN_ID} LIMIT 1;`) || undefined);
  psql(ctx.tag, `INSERT INTO share_prices (chain_id, vault_address, block_number, block_timestamp, price) SELECT chain_id, vault_address, 0, now() - interval '8 days', price FROM share_prices WHERE chain_id = ${EVM_CHAIN_ID} ORDER BY block_number DESC LIMIT 1 ON CONFLICT DO NOTHING;`);

  await send(council, ids().registry, abi, "setDefault", [loanId]);
  // The LP stakes again after the pocket's snapshot, so the later journeys find its shares.
  if (redeemed > 0n) {
    await send(w.lp, w.plusd, views, "approve", [w.vault, redeemed]);
    await send(w.lp, w.vault, stakedPlusdAbi, "deposit", [redeemed, me]);
  }

  const get = async (path: string) => ok(await http("GET", path, { token: trusteeTokenOf() }), path) as Entry;
  const financials = () => get(`/v1/loan-book/${loanId}/financials?${EVM_CHAIN}`);
  await until("the API to show the loan defaulted", async () => (await financials()).onchain_status === "Default" || undefined);
  const outstanding = (await chain<Entry>(ids().registry, "loanMoney", [loanId])).outstanding as bigint;
  const cap = async () => BigInt((await get(`/v1/loan-book/${loanId}/waterfall?${EVM_CHAIN}&amount=0`)).default_max_amount);
  // Interest accrues through Default, so the page's prefill lies between a cap read before it and one read after.
  const max = await cap();

  const vaults = byVault((v) => privateKeyToAccount(w.env[vaultKeyVar(v)] as Hex).address);
  const ui = await TrusteeUi.open(ctx.tag, await trusteeSession(ctx.tag, undefined, FORDEFI.trustee, FORDEFI.cashReporter), vaults.CASH_REPORTER);
  try {
    await ui.go(`/loans/${loanId}?chain=${EVM_CHAIN_ID}`, vaults.CASH_REPORTER);
    await ui.click("loan-detail-action-Record repayment");
    const amount = ui.id("record-repayment-amount");
    const submit = ui.page.locator('[data-testid="record-repayment-submit"]:enabled');
    await submit.waitFor();
    const editable = await amount.isEnabled();
    const prefill = await amount.inputValue();
    const maxAfter = await cap();
    await amount.fill((Number(maxAfter + units("1", 6)) / 1e6).toFixed(6));
    const refusal = ui.id("record-repayment-waterfall-error");
    await refusal.waitFor();
    const refused = { message: await refusal.innerText(), submitDisabled: await ui.id("record-repayment-submit").isDisabled() };
    await amount.fill(prefill);
    await refusal.waitFor({ state: "detached" });
    await submit.waitFor();
    // The API prices interest up to now, the app simulates `repay` in the latest block, and anvil mines only on a transaction.
    await anvil.request({ method: "evm_mine" } as never);
    await ui.signed(REPAY, () => ui.click("record-repayment-submit"));
    const after = (await chain<Entry>(ids().registry, "loanMoney", [loanId])).outstanding as bigint;
    ctx.recorded["evm.risk.defaultRepay"] = { editable, prefill: units(prefill.replace(/,/g, ""), 6).toString(), max: [max.toString(), maxAfter.toString()], outstanding: outstanding.toString(), outstandingAfter: after.toString(), refused };
  } finally {
    await ui.close();
  }

  const released = (await read<{ releasedTotal: bigint }>(pocket, "pocket", [loanId], pocketAbi)).releasedTotal;
  const claimable = await read<bigint>(pocket, "claimable", [loanId, holder.address], pocketAbi);
  const apy = await until("/v1/stats to show the loss", async () => {
    const served = (ok(await http("GET", `/v1/stats?${EVM_CHAIN}`), "stats") as Entry).vaults[0]?.apy;
    return Number(served) < 0 ? String(served) : undefined;
  });

  const browser = await chrome();
  try {
    const open = async (account: Address) => {
      const page = await browser.newPage({ viewport: { width: 1440, height: 1200 } });
      page.setDefaultTimeout(30_000);
      await page.addInitScript(
        ([key, value]) => {
          localStorage.setItem(key!, value!);
          localStorage.setItem("pipeline.wallet.termsAcknowledged", "true");
        },
        [E2E_EVM_ACCOUNT_STORAGE_KEY, account],
      );
      // A returning LP: the app restores the remembered wallet on load. Without one it opens on Stellar, which an EVM-only stack does not serve, and offers no Connect.
      await page.addInitScript(
        (id) => localStorage.setItem("wagmi.store", JSON.stringify({ state: { connections: { __type: "Map", value: [["e2e", { connector: { id } }]] }, current: null }, version: 2 })),
        E2E_EVM_WALLET_ID,
      );
      await page.goto(`http://localhost:${PORTS.lp}/stake`);
      return page;
    };
    const card = async (page: Page) => {
      await page.getByTestId(`default-pocket-row-${loanId}`).waitFor();
      // The reads land after the row; until then each value is a dash.
      await until("the pocket figures", async () => !Number.isNaN((await num(page, `default-pocket-claimable-${loanId}`)) + (await num(page, `default-pocket-balance-${loanId}`)) + (await num(page, `default-pocket-claimed-${loanId}`))) || undefined);
      return {
        balance: await num(page, `default-pocket-balance-${loanId}`),
        claimable: await num(page, `default-pocket-claimable-${loanId}`),
        claimed: await num(page, `default-pocket-claimed-${loanId}`),
        disabled: await page.getByTestId(`default-pocket-claim-${loanId}`).isDisabled(),
      };
    };

    const page = await open(holder.address);
    // The tooltip shows once the stats are in; until then the headline is a dash whatever the rate.
    await page.getByTestId("stake-apy-loss-info").waitFor();
    const headline = await page.getByTestId("stake-header").innerText();
    ctx.recorded["evm.risk.apy"] = { served: apy, headline };
    const before = await card(page);
    const balanceBefore = await read<bigint>(w.plusd, "balanceOf", [holder.address]);
    const from = await anvil.getBlockNumber({ cacheTime: 0 });
    await page.getByTestId(`default-pocket-claim-${loanId}`).click();
    const claim = await until("the Claimed event", async () => (await anvil.getContractEvents({ address: pocket, abi: pocketAbi, eventName: "Claimed", args: { loanId }, fromBlock: from }))[0]);
    await until("the card to show nothing claimable", async () => (await num(page, `default-pocket-claimable-${loanId}`)) === 0 || undefined);
    ctx.recorded["evm.risk.pocket"] = {
      released: released.toString(),
      claimable: claimable.toString(),
      before,
      after: await card(page),
      paid: String(claim.args.paid),
      to: claim.args.holder,
      holder: holder.address,
      plusdDelta: ((await read<bigint>(w.plusd, "balanceOf", [holder.address])) - balanceBefore).toString(),
      bystander: await card(await open(bystander.address)),
    };
  } finally {
    await browser.close();
  }

  await send(council, ids().registry, abi, "closeDefaulted", [loanId, CLOSURE.indexOf("Default")]);
  const closed = await chain<Entry>(ids().reader, "mutableLoanData", [loanId]);
  (ctx.recorded["evm.risk.defaultRepay"] as Entry).closed = [STATUS[closed.status], CLOSURE[closed.closureReason]];
}

const near = (shown: number, raw: string) => Math.abs(shown - Number(raw) / 1e6) < 0.01;

export const recoveryChecks: Check[] = [
  check("evm.risk.default-repay", "A defaulted loan is repaid from the trustee app: the Record repayment entry is shown, the amount is editable and capped at default_max_amount, a larger one is refused, and closeDefaulted then closes the loan (#3031)", (r) => {
    const d = need(r, "evm.risk.defaultRepay");
    const good =
      d.editable && BigInt(d.prefill) >= BigInt(d.max[0]) && BigInt(d.prefill) <= BigInt(d.max[1]) && BigInt(d.prefill) > BigInt(d.outstanding) && d.outstandingAfter === "0" && /in Default/.test(d.refused.message) && d.refused.submitDisabled && d.closed?.join() === "Closed,Default";
    return verdict(good, JSON.stringify(d));
  }),
  check("evm.risk.default-pocket", "After a repayment in Default the LP app lists the pocket; Claim pays the snapshot holder, after which nothing is claimable; a non-holder sees 0 and a disabled button (#1758)", (r) => {
    const p = need(r, "evm.risk.pocket");
    const good =
      BigInt(p.released) > 0n &&
      near(p.before.balance, p.released) &&
      near(p.before.claimable, p.claimable) &&
      near(p.before.claimable, p.released) &&
      !p.before.disabled &&
      p.paid === p.claimable &&
      p.to === p.holder &&
      p.plusdDelta === p.paid &&
      p.after.claimable === 0 &&
      near(p.after.claimed, p.paid) &&
      p.bystander.claimable === 0 &&
      p.bystander.disabled;
    return verdict(good, JSON.stringify(p));
  }),
  check("evm.risk.apy-after-loss", "After a carve-out /v1/stats serves a negative apy and the /stake headline shows no rate for it (#3046)", (r) => {
    const a = need(r, "evm.risk.apy");
    return verdict(Number(a.served) < 0 && a.headline.includes("—") && !/[-−]\s*\d/.test(a.headline), JSON.stringify(a));
  }),
];
