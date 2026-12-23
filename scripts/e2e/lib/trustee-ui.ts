// The trustee app in a headless Chrome: email sign-in, the direct Fordefi connect on the stand-in, and the proof that a click sent the expected call; see docs/e2e.md "EVM trustee journey".

import { join } from "node:path";
import { chromium, type Browser, type Page } from "playwright-core";
import { decodeFunctionData, parseAbi, toFunctionSelector, type Address, type Hex } from "viem";
import { PORTS } from "./env";
import { anvil } from "./evm-world";
import { stackDir } from "./stack";
import { until } from "./stellar-world";
import { E2E_EVM_ACCOUNT_STORAGE_KEY } from "../../../packages/wallet-connect/src/evm/e2eConnector";

const executeAbi = parseAbi(["function execute(address target, bytes data) payable returns (uint32)"]);
const APP = `http://localhost:${PORTS.trustee}`;
const TIMEOUT_MS = 20_000;

export const chrome = (): Promise<Browser> =>
  chromium.launch({ channel: "chrome" }).catch((e: unknown) => {
    throw new Error(`the browser journeys need Google Chrome: ${String(e).split("\n")[0]}`);
  });

export interface SignedCall {
  call: string;
  target: Address;
  vault: Address;
  hash: Hex;
}

export class TrusteeUi {
  private constructor(
    private readonly browser: Browser,
    readonly page: Page,
    private readonly tag: string,
    private vault: Address,
  ) {}

  static async open(tag: string, session: { email: string; password: string }, vault: Address): Promise<TrusteeUi> {
    const browser = await chrome();
    const page = await browser.newPage({ viewport: { width: 1440, height: 1200 } });
    page.setDefaultTimeout(TIMEOUT_MS);
    page.on("dialog", (d) => void d.accept());
    await page.addInitScript(() => localStorage.setItem("pipeline.trustee.network", "evm"));
    const ui = new TrusteeUi(browser, page, tag, vault);
    await page.goto(APP);
    await page.getByLabel("Email", { exact: true }).fill(session.email);
    await page.getByLabel("Password", { exact: true }).fill(session.password);
    await page.getByRole("button", { name: "Sign in", exact: true }).click();
    await ui.id("trustee-account-chip").waitFor();
    return ui;
  }

  close = () => this.browser.close();
  id = (testId: string) => this.page.getByTestId(testId);
  click = (testId: string) => this.id(testId).click();
  fill = (testId: string, value: string) => this.id(testId).fill(value);
  select = (testId: string, value: string) => this.id(testId).selectOption(value);

  /** A full page load, so nothing is served from the app's query cache, and the vault connected again, since a connection does not survive one. */
  async go(path: string, vault: Address): Promise<void> {
    await this.page.goto(`${APP}${path}`);
    await this.connect("trustee-wallet-connect", vault);
  }

  /** What an operator does to act for another role: picks its vault in Fordefi, then Refresh wallet in the app, on the same page. */
  switchTo = (vault: Address) => this.connect("trustee-wallet-change", vault);

  private async connect(item: string, vault: Address): Promise<void> {
    this.vault = vault;
    await this.page.evaluate(([key, value]) => localStorage.setItem(key, value), [E2E_EVM_ACCOUNT_STORAGE_KEY, vault] as const);
    const menu = this.page.getByRole("button", { name: "Account menu" });
    await menu.click();
    await this.click(item);
    await menu.click();
    await this.page.locator(`[data-testid="trustee-wallet"][title="${vault}"]`).waitFor();
    await this.page.keyboard.press("Escape");
  }

  /** Runs `act` and returns the stand-in's next transaction, which must succeed and carry `call`, directly or inside AccessManager.execute. */
  async signed(call: string, act: () => Promise<unknown>): Promise<SignedCall> {
    let next = (await anvil.getBlockNumber({ cacheTime: 0 })) + 1n;
    try {
      await act();
      const tx = await until(
        `the stand-in to send ${call}`,
        async () => {
          for (const latest = await anvil.getBlockNumber({ cacheTime: 0 }); next <= latest; next++) {
            const { transactions } = await anvil.getBlock({ blockNumber: next, includeTransactions: true });
            const own = transactions.find((t) => t.from.toLowerCase() === this.vault.toLowerCase());
            if (own) return own;
          }
          return undefined;
        },
        TIMEOUT_MS,
      );
      const wrapped = tx.input.startsWith(toFunctionSelector(executeAbi[0]));
      const [target, data] = wrapped ? decodeFunctionData({ abi: executeAbi, data: tx.input }).args : [tx.to as Address, tx.input];
      const { status } = await anvil.waitForTransactionReceipt({ hash: tx.hash });
      if (status !== "success") throw new Error(`${call} reverted in ${tx.hash}`);
      if (!data.startsWith(toFunctionSelector(call))) throw new Error(`expected ${call}, the app sent ${data.slice(0, 10)} to ${target}`);
      return { call, target, vault: this.vault, hash: tx.hash };
    } catch (e) {
      const shown = await this.page.locator('[role="alert"], [data-testid$="-error"], [data-testid$="-role"]').allInnerTexts();
      await this.page.screenshot({ path: join(stackDir(this.tag), "logs", "trustee-ui.png"), fullPage: true });
      throw new Error(`${call} at ${this.page.url()}: ${e instanceof Error ? e.message : e}; the page shows ${JSON.stringify(shown)}`);
    }
  }
}
