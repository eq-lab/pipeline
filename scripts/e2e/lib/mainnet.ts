// The stellar-mainnet profile: its config from the owner's env (E2E_MAINNET_*) and the readiness probe; see docs/e2e.md "Stellar mainnet profile".

import { readFileSync } from "node:fs";
import { parseEnv } from "node:util";
import { Address, Asset, Keypair, StrKey, xdr } from "@stellar/stellar-sdk";
import type { Accounts, Addresses, StellarNetwork } from "./env";
import { MAINNET_CHAIN_ID, MAINNET_PASSPHRASE, type GuardNetwork } from "./guard";

export const CONTRACT_VARS: Record<keyof Addresses, string> = {
  usdc: "E2E_MAINNET_USDC_ID",
  plusd: "E2E_MAINNET_PLUSD_ID",
  access_manager: "E2E_MAINNET_ACCESS_MANAGER_ID",
  deposit_manager: "E2E_MAINNET_DEPOSIT_MANAGER_ID",
  withdrawal_queue: "E2E_MAINNET_WITHDRAWAL_QUEUE_ID",
  staked_pl_usd: "E2E_MAINNET_STAKED_PLUSD_ID",
  pocket: "E2E_MAINNET_POCKET_ID",
  loan_registry: "E2E_MAINNET_LOAN_REGISTRY_ID",
  collateral_registry: "E2E_MAINNET_SECURITY_REGISTRY_ID",
  deal_token_factory: "E2E_MAINNET_DEAL_TOKEN_FACTORY_ID",
  minter: "E2E_MAINNET_MINTER_ID",
};
const ACCOUNT_VARS = {
  issuer: "E2E_MAINNET_PLUSD_ISSUER",
  depositCustodian: "E2E_MAINNET_DEPOSIT_CUSTODIAN",
  withdrawalCustodian: "E2E_MAINNET_WITHDRAWAL_CUSTODIAN",
  capitalWallet: "E2E_MAINNET_CAPITAL_WALLET",
} as const;
const SECRET_VARS = { verifierSecret: "E2E_MAINNET_VERIFIER_SECRET", relayerSecret: "E2E_MAINNET_RELAYER_SECRET", lpSecret: "E2E_MAINNET_LP_SECRET" } as const;
export const MAINNET_SECRET_NAMES = [...Object.values(SECRET_VARS), "INTERCEPTA_API_KEY", "FORDEFI_API_USER_TOKEN", "FORDEFI_API_SIGNING_KEY"];
export const INTERCEPTA_URL = "https://api.web3antivirus.io/api/public";
const DEFAULT_AMOUNT = "1";
const ONE_XLM = 10_000_000n;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface MainnetConfig {
  network: StellarNetwork;
  addresses: Addresses;
  accounts: Accounts;
  lp: Keypair;
  intercepta: { key: string; url: string };
  /** Real Fordefi and deposit routing env of the chain, as the worker reads it. */
  fordefi: Record<string, string>;
  /** Raw 7-decimal units: what the journey deposits (USDC) and then withdraws (PLUSD), and nothing more. */
  amounts: { deposit: bigint; withdrawal: bigint };
}

const raw = (s: string) => BigInt(s.split(".")[0] + (s.split(".")[1] ?? "").padEnd(7, "0"));

/** Process env over E2E_MAINNET_ENV_FILE; E2E_MAINNET_CONFIRM=yes only from the process env. Every problem is listed, no value is echoed. */
export function loadMainnetConfig(env: NodeJS.ProcessEnv = process.env): MainnetConfig {
  if (env.E2E_MAINNET_CONFIRM !== "yes") throw new Error("the stellar-mainnet profile reaches Stellar mainnet with real funds: set E2E_MAINNET_CONFIRM=yes to run it");
  const vars: Record<string, string | undefined> = { ...(env.E2E_MAINNET_ENV_FILE ? parseEnv(readFileSync(env.E2E_MAINNET_ENV_FILE, "utf8")) : {}), ...env };
  const problems: string[] = [];
  const get = (name: string, valid: (v: string) => boolean, what: string, fallback?: string) => {
    const v = vars[name]?.trim() || fallback;
    if (!v) problems.push(`${name}: missing`);
    else if (!valid(v)) problems.push(`${name}: not ${what}`);
    return v ?? "";
  };
  const url = (name: string, fallback?: string) => get(name, (v) => URL.canParse(v) && new URL(v).protocol === "https:", "an https URL", fallback);
  const contract = (name: string) => get(name, StrKey.isValidContract, "a contract id (C…)");
  const account = (name: string) => get(name, StrKey.isValidEd25519PublicKey, "an account (G…)");
  const secret = (name: string) => get(name, StrKey.isValidEd25519SecretSeed, "a secret seed (S…)");
  const amount = (name: string) => get(name, (v) => /^\d+(\.\d{1,7})?$/.test(v) && raw(v) > 0n, "a positive amount with at most 7 decimals", DEFAULT_AMOUNT);

  const network = { id: MAINNET_CHAIN_ID, passphrase: MAINNET_PASSPHRASE, rpc: url("E2E_MAINNET_RPC_URL"), horizon: url("E2E_MAINNET_HORIZON_URL") };
  const addresses = Object.fromEntries(Object.entries(CONTRACT_VARS).map(([k, name]) => [k, contract(name)])) as unknown as Addresses;
  const pub = Object.fromEntries(Object.entries(ACCOUNT_VARS).map(([k, name]) => [k, account(name)])) as Record<keyof typeof ACCOUNT_VARS, string>;
  const secrets = Object.fromEntries(Object.entries(SECRET_VARS).map(([k, name]) => [k, secret(name)])) as Record<keyof typeof SECRET_VARS, string>;
  const intercepta = { key: get("INTERCEPTA_API_KEY", (v) => v.length > 0, "a key"), url: url("INTERCEPTA_BASE_URL", INTERCEPTA_URL) };
  // The worker's own startup checks (FordefiSettings, RoutingSettings), so the readiness config check catches them before the stack comes up.
  const id = MAINNET_CHAIN_ID;
  const fordefi = {
    FORDEFI_API_USER_TOKEN: get("FORDEFI_API_USER_TOKEN", () => true, ""),
    FORDEFI_API_SIGNING_KEY: get("FORDEFI_API_SIGNING_KEY", (v) => v.startsWith("-----BEGIN"), "a PEM private key"),
    [`CHAIN_${id}_FORDEFI_VAULT_ID`]: get("E2E_MAINNET_FORDEFI_VAULT_ID", (v) => UUID.test(v), "a Fordefi vault UUID"),
    [`CHAIN_${id}_FORDEFI_VAULT_ADDRESS`]: account("E2E_MAINNET_FORDEFI_VAULT_ADDRESS"),
    [`CHAIN_${id}_FORDEFI_CHAIN`]: get("E2E_MAINNET_FORDEFI_CHAIN", (v) => v.startsWith("stellar_"), "a Fordefi chain id starting with stellar_"),
    [`CHAIN_${id}_DEPOSIT_ROUTING_ASSET`]: get("E2E_MAINNET_ROUTING_ASSET", (v) => /^[A-Za-z0-9]{1,12}:/.test(v) && StrKey.isValidEd25519PublicKey(v.split(":")[1]), "a CODE:ISSUER asset (USDC:G…)"),
    [`CHAIN_${id}_DEPOSIT_ROUTING_CLEAN_WALLET`]: account("E2E_MAINNET_ROUTING_CLEAN_WALLET"),
    [`CHAIN_${id}_DEPOSIT_ROUTING_FLAGGED_WALLET`]: account("E2E_MAINNET_ROUTING_FLAGGED_WALLET"),
  };
  const [clean, flagged] = [fordefi[`CHAIN_${id}_DEPOSIT_ROUTING_CLEAN_WALLET`], fordefi[`CHAIN_${id}_DEPOSIT_ROUTING_FLAGGED_WALLET`]];
  if (clean && clean === flagged) problems.push("E2E_MAINNET_ROUTING_FLAGGED_WALLET: the same as E2E_MAINNET_ROUTING_CLEAN_WALLET");
  const [deposit, withdrawal] = [amount("E2E_MAINNET_DEPOSIT_USDC"), amount("E2E_MAINNET_WITHDRAWAL_PLUSD")];
  if (!problems.length && raw(withdrawal) > raw(deposit)) problems.push("E2E_MAINNET_WITHDRAWAL_PLUSD: more than E2E_MAINNET_DEPOSIT_USDC");
  if (problems.length) throw new Error(`stellar-mainnet config (see docs/e2e.md "Stellar mainnet profile"):\n  ${problems.join("\n  ")}`);
  return {
    network,
    addresses,
    accounts: { ...pub, verifierSecret: secrets.verifierSecret, relayerSecret: secrets.relayerSecret, browserLpSecret: "", cleanWallet: clean },
    lp: Keypair.fromSecret(secrets.lpSecret),
    intercepta,
    fordefi,
    amounts: { deposit: raw(deposit), withdrawal: raw(withdrawal) },
  };
}

/** The guard's view of a mainnet stack: chain 99000002, the mainnet passphrase, and exactly the configured RPC, Horizon and Intercepta hosts. */
export const guardNetwork = (c: MainnetConfig): GuardNetwork => ({
  chainId: c.network.id,
  passphrase: c.network.passphrase,
  hosts: [...new Set([c.network.rpc, c.network.horizon, c.intercepta.url].map((u) => new URL(u).hostname))],
});

/** The secret values of the config, which the stack keeps out of every file it writes. */
export const mainnetSecrets = (c: MainnetConfig) => [c.intercepta.key, c.fordefi.FORDEFI_API_USER_TOKEN, c.fordefi.FORDEFI_API_SIGNING_KEY, c.accounts.verifierSecret, c.accounts.relayerSecret, c.lp.secret()];

export async function jsonRpc<T>(url: string, method: string, params?: unknown): Promise<T> {
  const r = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) });
  const body = (await r.json().catch(() => ({}))) as { result?: T; error?: { message?: string } };
  if (body.result === undefined) throw new Error(`${method}: ${body.error?.message ?? `HTTP ${r.status}`}`);
  return body.result;
}

export const instanceKey = (id: string) =>
  xdr.LedgerKey.contractData(
    new xdr.LedgerKeyContractData({ contract: Address.fromString(id).toScAddress(), key: xdr.ScVal.scvLedgerKeyContractInstance(), durability: xdr.ContractDataDurability.persistent() }),
  ).toXDR("base64");

interface HorizonBalance {
  asset_type: string;
  asset_code?: string;
  asset_issuer?: string;
  balance: string;
}

/** Config, RPC and Horizon on mainnet, every contract id deployed, the LP funded (USDC, PLUSD trustline, XLM for fees) and one Intercepta Quick Scan of the LP as a connectivity probe only (screening is Deep Scan); no transaction. Returns the failures. */
export async function readiness(c: MainnetConfig, log: (line: string) => void = console.log): Promise<string[]> {
  const { rpc, horizon, passphrase } = c.network;
  const lp = c.lp.publicKey();
  const probes: [string, () => Promise<string | undefined>][] = [
    ["Soroban RPC", async () => {
      const [health, network] = await Promise.all([jsonRpc<{ status?: string }>(rpc, "getHealth"), jsonRpc<{ passphrase?: string }>(rpc, "getNetwork")]);
      if (health.status !== "healthy") return `status ${health.status}`;
      return network.passphrase === passphrase ? undefined : `network "${network.passphrase}", not mainnet`;
    }],
    ["Horizon", async () => {
      const root = (await (await fetch(horizon)).json()) as { network_passphrase?: string };
      return root.network_passphrase === passphrase ? undefined : `network "${root.network_passphrase}", not mainnet`;
    }],
    ["contracts", async () => {
      const ids = Object.entries(c.addresses);
      const keys = ids.map(([, id]) => instanceKey(id));
      const { entries = [] } = await jsonRpc<{ entries?: { key: string }[] }>(rpc, "getLedgerEntries", { keys });
      const found = new Set(entries.map((e) => e.key));
      const missing = ids.filter((_, i) => !found.has(keys[i])).map(([k, id]) => `${CONTRACT_VARS[k as keyof Addresses]}=${id}`);
      return missing.length ? `not deployed: ${missing.join(", ")}` : undefined;
    }],
    ["LP account", async () => {
      const r = await fetch(`${horizon}/accounts/${lp}`);
      if (!r.ok) return `${lp}: HTTP ${r.status}`;
      const a = (await r.json()) as { balances: HorizonBalance[]; subentry_count: number };
      const usdc = a.balances.find((b) => b.asset_code === "USDC" && b.asset_issuer && new Asset("USDC", b.asset_issuer).contractId(passphrase) === c.addresses.usdc);
      const plusd = a.balances.find((b) => b.asset_code === "PLUSD" && b.asset_issuer === c.accounts.issuer);
      const xlm = raw(a.balances.find((b) => b.asset_type === "native")?.balance ?? "0");
      const spare = xlm - BigInt(2 + a.subentry_count) * (ONE_XLM / 2n);
      const out = [
        !usdc || raw(usdc.balance) < c.amounts.deposit ? `${lp} holds ${usdc?.balance ?? "no"} USDC, the deposit is ${Number(c.amounts.deposit) / 1e7}` : "",
        plusd ? "" : `${lp} has no PLUSD trustline`,
        spare < ONE_XLM ? `${lp} has less than 1 XLM above its reserve for fees` : "",
      ].filter(Boolean);
      return out.length ? out.join("; ") : undefined;
    }],
    ["Intercepta", async () => {
      const r = await fetch(`${c.intercepta.url}/v2/extension/stellar/account/${lp}/quick-scan`, { headers: { "X-API-KEY": c.intercepta.key } });
      return r.ok ? undefined : `Quick Scan of ${lp}: HTTP ${r.status}`;
    }],
  ];
  const failures: string[] = [];
  for (const [name, probe] of probes) {
    const problem = await probe().catch((e: unknown) => (e instanceof Error ? e.message : String(e)));
    log(`${problem ? "❌" : "✅"} ${name}${problem ? `: ${problem}` : ""}`);
    if (problem) failures.push(`${name}: ${problem}`);
  }
  return failures;
}
