// up / down / prepare of the local e2e stack (scripts/e2e/up.sh, down.sh); see docs/e2e.md "Local stack".

import { execFileSync, spawn, spawnSync } from "node:child_process";
import { generateKeyPairSync } from "node:crypto";
import * as fs from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { keccak256, toFunctionSelector, toHex } from "viem";
import { english, generateMnemonic, generatePrivateKey, mnemonicToAccount, privateKeyToAccount } from "viem/accounts";
import { EVM_CONTRACTS, generateEnv, PORTS, SPACES, type Accounts, type Addresses, type EvmDeployment } from "./lib/env";
import { EVM_CHAIN_ID, guard, STANDALONE_PASSPHRASE, type GuardNetwork } from "./lib/guard";
import { guardNetwork, loadMainnetConfig, mainnetSecrets, readiness, type MainnetConfig } from "./lib/mainnet";
import { e2eHome, errorMessage, readJson, stackDir } from "./lib/stack";
import { FORDEFI } from "./lib/fordefi";
import { Asset, classic, friendbot, stackKey, stackStellarEnv, trust } from "./lib/stellar";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, "../..");
const COMPOSE = join(HERE, "compose.yml");
const LABEL = "pipeline-e2e.tag";
export const CHAINS = ["stellar", "evm"] as const;
export type Chain = (typeof CHAINS)[number];
const HEALTH_TIMEOUT_MS = Number(process.env.E2E_HEALTH_TIMEOUT_MS || 180_000);

export class E2EError extends Error {
  constructor(message: string, readonly code = 2) {
    super(message);
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const lockPath = () => join(e2eHome(), "stack.lock");
const sh = (cmd: string, args: string[], opts: { cwd?: string; env?: NodeJS.ProcessEnv } = {}) =>
  execFileSync(cmd, args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], ...opts }).trim();

function logged(log: string, cmd: string, args: string[], opts: { cwd?: string; env?: NodeJS.ProcessEnv } = {}) {
  const fd = fs.openSync(log, "a");
  const r = spawnSync(cmd, args, { stdio: ["ignore", fd, fd], ...opts });
  fs.closeSync(fd);
  if (r.status !== 0) throw new E2EError(`${cmd} ${args.join(" ")} failed; see ${log}`);
}

export function cleanEnv(generated: Record<string, string>): Record<string, string> {
  return { PATH: process.env.PATH ?? "/usr/bin:/bin", HOME: process.env.HOME ?? "/", ...generated };
}

export function startService(tag: string, name: string, cmd: string, args: string[], generated: Record<string, string>, cwd = join(stackDir(tag), "run")) {
  const dir = stackDir(tag);
  for (const d of ["logs", "pids", "run"]) fs.mkdirSync(join(dir, d), { recursive: true });
  // dotenvy loads the first .env walking up from the cwd; this empty one stops it before an ancestor's (e.g. ~/.env).
  fs.writeFileSync(join(dir, "run", ".env"), "# empty on purpose: see docs/e2e.md \"Clean environment\"\n");
  const log = join(dir, "logs", `${name}.log`);
  const fd = fs.openSync(log, "a");
  const child = spawn(cmd, args, { cwd, env: cleanEnv(generated), detached: true, stdio: ["ignore", fd, fd] });
  fs.closeSync(fd);
  child.unref();
  fs.writeFileSync(join(dir, "pids", `${name}.pid`), String(child.pid));
  return { pid: child.pid!, log };
}

export function acquireStackLock(tag: string, reclaim: boolean): void {
  fs.mkdirSync(e2eHome(), { recursive: true });
  for (;;) {
    try {
      fs.writeFileSync(lockPath(), tag, { flag: "wx" });
      return;
    } catch {
      const holder = fs.existsSync(lockPath()) ? fs.readFileSync(lockPath(), "utf8").trim() : "";
      if (holder && holder !== tag && !reclaim)
        throw new E2EError(`stack "${holder}" holds ${lockPath()}; tear it down with: scripts/e2e/down.sh --tag ${holder} (or pass --reclaim)`);
      down(holder || tag);
    }
  }
}

function portHolder(port: number): string | undefined {
  const r = spawnSync("lsof", ["-nP", `-iTCP:${port}`, "-sTCP:LISTEN", "-Fpc"], { encoding: "utf8" });
  const pid = /^p(\d+)/m.exec(r.stdout ?? "")?.[1];
  return pid ? `pid ${pid} (${/^c(.+)/m.exec(r.stdout)?.[1] ?? "?"})` : undefined;
}

function assertPortsFree() {
  for (const [name, port] of Object.entries(PORTS)) {
    const holder = portHolder(port);
    if (holder) throw new E2EError(`port ${port} (${name}) is taken by ${holder}`);
  }
}

async function waitFor(name: string, log: string, probe: () => Promise<boolean>) {
  const deadline = Date.now() + HEALTH_TIMEOUT_MS;
  while (Date.now() < deadline) {
    if (await probe().catch(() => false)) return;
    await sleep(1000);
  }
  throw new E2EError(`${name} did not become healthy within ${HEALTH_TIMEOUT_MS / 1000}s; log: ${log}`);
}

/**
 * Postgres accepts queries, not just the forwarded port. Over TCP (-h 127.0.0.1), because the image's
 * first-start init runs a temporary server on the unix socket only and then restarts it: a socket probe
 * would report ready during init, and `down` removes the volume, so every `up` goes through init.
 */
const pgReady = (tag: string) =>
  spawnSync("docker", ["compose", "-f", COMPOSE, "exec", "-T", "postgres", "pg_isready", "-h", "127.0.0.1", "-U", "pipeline", "-d", "pipeline_e2e"], { env: composeEnv(tag), timeout: 10_000 }).status === 0;
const http = async (url: string, init?: RequestInit) => (await fetch(url, init)).status < 500;
const jsonRpc = async <T>(url: string, method: string, params?: unknown[]): Promise<T | undefined> => {
  const r = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
  return ((await r.json()) as { result?: T }).result;
};
const LOCAL_RPC = `http://localhost:${PORTS.stellar}/rpc`;
const stellarHealthy = async () => (await jsonRpc<{ status?: string }>(LOCAL_RPC, "getHealth"))?.status === "healthy";
const anvilHealthy = async () => Number(await jsonRpc<string>(`http://localhost:${PORTS.evm}`, "eth_chainId", [])) === Number(EVM_CHAIN_ID);

/** The ledger the indexer starts from: the latest one before the deploy (on mainnet: before the stack starts), so it sees every event after it. */
export async function deployStartLedger(rpc = LOCAL_RPC): Promise<number> {
  const seq = (await jsonRpc<{ sequence?: number }>(rpc, "getLatestLedger"))?.sequence;
  if (!Number.isInteger(seq) || seq! < 1) throw new E2EError(`stellar getLatestLedger returned no ledger (${seq})`);
  return seq!;
}
const alive = (pid: number) => async () => {
  await sleep(5000);
  process.kill(pid, 0);
  return true;
};

const composeEnv = (tag: string, evmMnemonic = ""): NodeJS.ProcessEnv => ({
  ...process.env,
  E2E_TAG: tag,
  E2E_PORT_POSTGRES: String(PORTS.postgres),
  E2E_PORT_MINIO: String(PORTS.minio),
  E2E_PORT_STELLAR: String(PORTS.stellar),
  E2E_PORT_EVM: String(PORTS.evm),
  E2E_EVM_MNEMONIC: evmMnemonic,
  E2E_SPACES_KEY: SPACES.key,
  E2E_SPACES_SECRET: SPACES.secret,
});

export interface ContractsSource {
  name: string;
  repo: string;
  ref: string;
  /** Builds the checked-out clone in place; runs once per ref, before the clone is renamed into the cache. */
  build: (dir: string, log: string) => void;
}

export const STELLAR_CONTRACTS: ContractsSource = {
  name: "pipeline-stellar-contracts",
  repo: process.env.E2E_STELLAR_CONTRACTS_REPO || "https://github.com/eq-lab/pipeline-stellar-contracts.git",
  ref: process.env.E2E_STELLAR_CONTRACTS_REF || "e9881ac",
  build: (dir, log) => logged(log, "stellar", ["contract", "build"], { cwd: dir }),
};

export const EVM_CONTRACTS_SOURCE: ContractsSource = {
  name: "pipeline-contracts",
  repo: process.env.E2E_CONTRACTS_REPO || "https://github.com/eq-lab/pipeline-contracts.git",
  ref: process.env.E2E_CONTRACTS_REF || "0bbec7b",
  build: (dir, log) => {
    logged(log, "git", ["-C", dir, "submodule", "update", "--init", "--recursive", "--quiet"]);
    const file = join(dir, CHAIN_VALUES);
    fs.writeFileSync(file, patchChainValues(fs.readFileSync(file, "utf8")));
    logged(log, "forge", ["build"], { cwd: dir });
  },
};

const CHAIN_VALUES = "script/base/ChainValues.sol";

/** Holders of pipeline-contracts' anvil values, as indexes into the run's mnemonic accounts; USDC is the mock deployed first. */
export const EVM_ROLES = {
  AccessManagerOwner: 0,
  DepositManagerAdmin: 0,
  WithdrawalQueueAdmin: 0,
  EmergencyRole: 0,
  WhitelistManager: 0,
  Treasury: 1,
  Custodian: 2,
  WithdrawalQueue__TokenHolderMCP: 2,
  DepositManager__Verifier: 3,
  WithdrawalQueue__Verifier: 3,
  LoanRegistry__CapitalWallet: 4,
  LoanRegistryManager: 5,
  MintCaller: 6,
  MinterOps: 7,
  SecurityAgent: 8,
  SecurityValuer: 9,
  SecurityRiskCouncil: 0,
  SecurityInspectionOperator: 2,
  SecurityTrustee: 0,
} as const;
const EVM_ACCOUNTS = 10;
const TRUSTEE_APP_ROLES = ["RISK_COUNCIL_ROLE", "LOAN_REGISTRY_MANAGER_ADMIN_ROLE", "MINT_CALLER_ROLE", "MINTER_OPS_ROLE", "SECURITY_AGENT_ROLE", "SECURITY_RISK_COUNCIL_ROLE", "SECURITY_INSPECTION_OPERATOR_ROLE"];

/**
 * shortcut: the pinned scripts hard-code anvil's default-mnemonic holders and mainnet USDC for chain 31337, so the
 * cache build rewrites each to `vm.envAddress("E2E_EVM_<name>")`; drop this once pipeline-contracts reads them from the env.
 */
export function patchChainValues(source: string): string {
  const found: string[] = [];
  const out = source.replace(
    /(values\[ANVIL_CHAIN_ID\]\["(\w+)"\] =\s*bytes32\(uint256\(uint160\()0x[0-9a-fA-F]{40}\)/g,
    (_, head: string, name: string) => (found.push(name), `${head}Vm(0x7109709ECfa91a80626fF3989D68f67F5b1DD12D).envAddress("E2E_EVM_${name}"))`),
  );
  const expected = [...Object.keys(EVM_ROLES), "USDC"];
  if ([...found].sort().join() !== [...expected].sort().join())
    throw new E2EError(`${CHAIN_VALUES} has the anvil addresses [${found.join(", ")}]; the e2e patch expects [${expected.join(", ")}]`);
  return out.replace(/^pragma solidity .*$/m, (line) => `${line}\n\nimport {Vm} from "forge-std/Vm.sol";`);
}

export function contractsDir(src: ContractsSource = STELLAR_CONTRACTS) {
  return join(e2eHome(), "contracts", `${src.name}@${src.ref}`);
}

const LOCK_GRACE_MS = 60_000;

/** True once the process holding a contracts-cache lock is gone (a killed build), so a waiter may break it. */
export function lockHolderGone(lock: string): boolean {
  let pid: number;
  try {
    pid = Number(fs.readFileSync(join(lock, "pid"), "utf8"));
  } catch {
    // No pid yet (the holder is between mkdir and writing it) or a lock from before pid files: judge by age.
    try {
      return Date.now() - fs.statSync(lock).mtimeMs > LOCK_GRACE_MS;
    } catch {
      return false;
    }
  }
  try {
    process.kill(pid, 0);
    return false;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "ESRCH";
  }
}

export async function ensureContracts(src: ContractsSource = STELLAR_CONTRACTS): Promise<string> {
  const { ref } = src;
  const dir = contractsDir(src);
  const lock = `${dir}.lock`;
  fs.mkdirSync(join(e2eHome(), "contracts"), { recursive: true });
  let announced = false;
  while (!fs.existsSync(dir)) {
    try {
      fs.mkdirSync(lock);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
      if (lockHolderGone(lock)) {
        // Rename first: of several waiters only one moves the stale lock away.
        const stale = `${lock}.stale-${process.pid}`;
        try {
          fs.renameSync(lock, stale);
          fs.rmSync(stale, { recursive: true, force: true });
          console.error(`broke the stale contracts lock ${lock} left by a killed build`);
        } catch {
          /* another waiter broke it first */
        }
        continue;
      }
      if (!announced) console.error(`waiting for ${lock}: another invocation is building ${ref}`);
      announced = true;
      await sleep(2000);
      continue;
    }
    try {
      fs.writeFileSync(join(lock, "pid"), String(process.pid));
      if (fs.existsSync(dir)) break;
      const tmp = fs.mkdtempSync(join(e2eHome(), "contracts", ".tmp-"));
      const log = join(e2eHome(), "contracts", `build-${ref}.log`);
      logged(log, "git", ["clone", "--quiet", src.repo, tmp]);
      logged(log, "git", ["-C", tmp, "checkout", "--quiet", ref]);
      src.build(tmp, log);
      try {
        fs.renameSync(tmp, dir);
      } catch (e) {
        // A lock broken while its holder was still alive lets two builds race; the first rename wins.
        if (!fs.existsSync(dir)) throw e;
        fs.rmSync(tmp, { recursive: true, force: true });
      }
    } finally {
      const mine = (() => {
        try {
          return fs.readFileSync(join(lock, "pid"), "utf8") === String(process.pid);
        } catch {
          return false;
        }
      })();
      if (mine) fs.rmSync(lock, { recursive: true, force: true });
    }
  }
  return dir;
}

export async function prepare() {
  fs.mkdirSync(e2eHome(), { recursive: true });
  logged(join(e2eHome(), "prepare.log"), "docker", ["compose", "-f", COMPOSE, "pull"], { env: composeEnv("prepare") });
  for (const src of [STELLAR_CONTRACTS, EVM_CONTRACTS_SOURCE]) console.log(`contracts: ${await ensureContracts(src)}`);
}

export function evmAccounts(mnemonic: string) {
  return Array.from({ length: EVM_ACCOUNTS }, (_, i) => {
    const account = mnemonicToAccount(mnemonic, { addressIndex: i });
    return { address: account.address, key: toHex(account.getHdKey().privateKey!) };
  });
}

/** Mock USDC, then pipeline-contracts' Deploy, RoleSetup and Configure, sent from anvil's unlocked accounts of this run's mnemonic. */
async function deployEvmContracts(tag: string, contracts: string, mnemonic: string): Promise<EvmDeployment> {
  const dir = stackDir(tag);
  const log = join(dir, "logs", "evm-deploy.log");
  const work = join(dir, "evm-contracts");
  // A fresh copy per stack: the scripts write deployments/anvil-<tag>.json under the project root and skip what it lists.
  for (const stale of [work, log]) fs.rmSync(stale, { recursive: true, force: true });
  fs.cpSync(contracts, work, { recursive: true, filter: (f) => basename(f) !== ".git" });
  const accounts = evmAccounts(mnemonic);
  const env = cleanEnv(Object.fromEntries(Object.entries(EVM_ROLES).map(([name, i]) => [`E2E_EVM_${name}`, accounts[i].address])));
  const rpc = ["--rpc-url", `http://localhost:${PORTS.evm}`, "--unlocked"];
  const deployer = accounts[EVM_ROLES.AccessManagerOwner].address;
  logged(log, "forge", ["create", "test/mocks/USDCMock.t.sol:USDCMock", ...rpc, "--from", deployer, "--broadcast"], { cwd: work, env });
  const usdc = /Deployed to: (0x[0-9a-fA-F]{40})/.exec(fs.readFileSync(log, "utf8"))?.[1];
  if (!usdc) throw new E2EError(`forge create printed no USDCMock address; see ${log}`);
  env.E2E_EVM_USDC = usdc;
  for (const script of ["Deploy", "RoleSetup", "Configure"])
    logged(log, "forge", ["script", `script/${script}.s.sol`, "--sig", "run(string)", "e2e", ...rpc, "--sender", deployer, "--broadcast"], { cwd: work, env });
  const deployed = readJson<Record<string, { proxy?: string; address?: string }>>(join(work, "deployments", "anvil-e2e.json")) ?? {};
  const addresses = { USDC: usdc } as EvmDeployment["addresses"];
  for (const key of EVM_CONTRACTS) {
    const a = deployed[key]?.proxy ?? deployed[key]?.address;
    if (!a) throw new E2EError(`deployments/anvil-e2e.json lists no ${key}; see ${log}`);
    addresses[key] = a;
  }
  const at = (role: keyof typeof EVM_ROLES) => accounts[EVM_ROLES[role]];
  // shortcut: the pinned scripts give the risk actions to LoanRegistryManager and leave pause/unpause to the AccessManager admin; the stack moves them to the role of one generated key (a Safe on mainnet), drop this once the scripts have a risk council.
  const riskCouncilKey = generatePrivateKey();
  const riskCouncil = privateKeyToAccount(riskCouncilKey).address;
  const roleIdOf = (name: string) => String(BigInt(`0x${keccak256(toHex(name)).slice(2, 18)}`));
  const roleId = roleIdOf("RISK_COUNCIL_ROLE");
  const cast = (...args: string[]) => logged(log, "cast", ["send", "--unlocked", "--from", deployer, "--rpc-url", `http://localhost:${PORTS.evm}`, addresses.AccessManager, ...args], { env });
  const mapRole = (target: string, sigs: string[]) => cast("setTargetFunctionRole(address,bytes4[],uint64)", target, `[${sigs.map((s) => toFunctionSelector(s)).join(",")}]`, roleId);
  mapRole(addresses.PipelineLoanRegistry, ["setDefault(uint256)", "writeDown(uint256,uint256)", "closeDefaulted(uint256,uint8)"]);
  for (const c of ["PipelineDepositManager", "PipelineUSD", "StakedPipelineUSD", "PipelineWithdrawalQueue"] as const) mapRole(addresses[c], ["pause()", "unpause()"]);
  cast("grantRole(uint64,address,uint32)", roleId, riskCouncil, "0");
  // shortcut: the trustee app's Fordefi stand-in is one key holding every role its pages sign with (one vault per role in production); split it when a journey has to switch vaults.
  const trusteeKey = generatePrivateKey();
  const trustee = privateKeyToAccount(trusteeKey).address;
  for (const name of TRUSTEE_APP_ROLES) cast("grantRole(uint64,address,uint32)", roleIdOf(name), trustee, "0");
  // Deposits land on the Fordefi stand-in's vault, which routes them to wallet 1 (the custodian) or wallet 2.
  logged(log, "cast", ["send", "--unlocked", "--from", deployer, "--rpc-url", `http://localhost:${PORTS.evm}`, addresses.PipelineDepositManager, "setCustodian(address)", FORDEFI.evm.vault], { env });
  // The LP app's e2e test wallet starts with 100 ETH and 1000 USDC; the risk council needs gas.
  const browserLpKey = generatePrivateKey();
  const browserLp = privateKeyToAccount(browserLpKey).address;
  const fund: [string, unknown[]][] = [["anvil_setBalance", [browserLp, toHex(10n ** 20n)]], ["anvil_setBalance", [riskCouncil, toHex(10n ** 20n)]], ["anvil_setBalance", [trustee, toHex(10n ** 20n)]], ["anvil_dealERC20", [browserLp, usdc, toHex(1_000_000_000n)]]];
  for (const [method, params] of fund)
    if ((await jsonRpc(`http://localhost:${PORTS.evm}`, method, params)) === undefined) throw new E2EError(`${method} failed for the LP app's e2e test wallet`);
  const pricePollerStartBlock = Number(await jsonRpc<string>(`http://localhost:${PORTS.evm}`, "eth_blockNumber", []));
  return {
    addresses,
    accounts: {
      relayerKey: at("WhitelistManager").key,
      verifierKey: at("DepositManager__Verifier").key,
      capitalWallet: at("LoanRegistry__CapitalWallet").address,
      custodian: at("Custodian").address,
      browserLpKey,
      riskCouncilKey,
      trusteeKey,
    },
    pricePollerStartBlock,
  };
}

/** Only PATH and HOME of the caller: the contracts' lib.sh `cfg` lets any uppercased variable (USDC, ACCOUNT, RPC_URL, ...) override config.json, and the stellar CLI reads STELLAR_*. */
export const deployEnv = (tag: string) => ({ ...stackStellarEnv(tag, cleanEnv({})), NETWORK: "e2e", SKIP_BUILD: "1", STEP_DELAY: "0" });

const COUNCIL_DELAY_SEC = 5;

async function deployContracts(tag: string, contracts: string, startLedger: number): Promise<{ addresses: Addresses; accounts: Accounts }> {
  const dir = stackDir(tag);
  const log = join(dir, "logs", "deploy.log");
  const env = deployEnv(tag);
  const stellar = (...args: string[]) => sh("stellar", args, { env });
  stellar("network", "add", "e2e", "--rpc-url", `http://localhost:${PORTS.stellar}/rpc`, "--network-passphrase", STANDALONE_PASSPHRASE);
  const names = ["deployer", "usdc-issuer", "verifier", "relayer", "trustee", "risk-council", "risk-council-delayed", "capital", "lp-browser"] as const;
  const addr: Record<string, string> = {};
  for (const n of names) {
    // `keys generate --fund` exits 0 when friendbot is not up yet, so the probe asks Horizon whether the account exists.
    await waitFor(`friendbot (${n})`, log, async () => {
      logged(log, "stellar", ["keys", "generate", n, "--network", "e2e", "--fund", "--overwrite"], { env });
      addr[n] = stellar("keys", "address", n);
      return (await fetch(`http://localhost:${PORTS.stellar}/accounts/${addr[n]}`)).ok;
    });
  }
  // The Minter refuses a custodian without USDC and PLUSD trustlines; one opened before deploy-all's init-asset (AUTH_REQUIRED) is authorized from the start.
  for (const line of [`USDC:${addr["usdc-issuer"]}`, `PLUSD:${addr.deployer}`])
    logged(log, "stellar", ["tx", "new", "change-trust", "--source-account", "capital", "--line", line, "--network", "e2e"], { env });
  // Deposit routing: deposits land on the Fordefi stand-in's vault, which pays wallet 1 (the deployer, the withdrawal custodian) or wallet 2.
  logged(log, "stellar", ["tx", "new", "change-trust", "--source-account", "deployer", "--line", `USDC:${addr["usdc-issuer"]}`, "--network", "e2e"], { env });
  for (const kp of [FORDEFI.stellar.vault, FORDEFI.stellarFlaggedWallet]) {
    await friendbot(kp.publicKey());
    await classic(kp, [trust(new Asset("USDC", addr["usdc-issuer"]))]);
  }
  const work = join(dir, "contracts");
  fs.mkdirSync(work, { recursive: true });
  fs.cpSync(join(contracts, "deployments"), join(work, "deployments"), { recursive: true });
  fs.symlinkSync(join(contracts, "target"), join(work, "target"));
  const net = join(work, "deployments", "networks", "e2e");
  fs.mkdirSync(net, { recursive: true });
  const now = (a: string) => [{ address: a, delay: "0" }];
  const config = {
    account: "deployer",
    asset_code: "PLUSD",
    usdc: "",
    usdc_mock_issuer: "usdc-issuer",
    rpc_url: `http://localhost:${PORTS.stellar}/rpc`,
    allowance_ttl: "518400",
    access_manager: { admin: addr.deployer },
    deposit_manager: { custodian: FORDEFI.stellar.vault.publicKey(), verifier: addr.verifier, min_deposit: "10000000", tx_limit: "50000000000000", window_limit: "100000000000000", window: "86400", shift: "0" },
    // No approve_amount: deploy-all's approve-usdc passes --expiration_ledger, but the USDC SAC's approve takes live_until_ledger; the approval follows deploy-all.
    withdrawal_queue: { custodian: addr.deployer, verifier: addr.verifier },
    staked_pl_usd: { name: "Staked Pipeline USD", symbol: "sPLUSD", decimals_offset: "0" },
    loan_registry: { name: "Pipeline Loan Registry", symbol: "PLLR", capital_wallet: addr.capital, max_fee_bps: "5000", max_residual: "1000000000" },
    deal_tokens: { debt_issuer: addr.trustee },
    minter: { treasury: addr.capital, custodians: [addr.capital], tx_limit: "10000000000000", window_limit: "100000000000000", window: "86400", shift: "0" },
    access: {
      whitelist_admin: [...now(addr.deployer), ...now(addr.relayer)],
      trustee: now(addr.trustee),
      // risk-council-delayed holds RISK_COUNCIL with an execution delay, so its calls are scheduled, then executed (#2713).
      risk_council: [...now(addr["risk-council"]), { address: addr["risk-council-delayed"], delay: String(COUNCIL_DELAY_SEC) }],
      security_agent: now(addr.trustee),
      cash_reporter: now(addr.trustee),
      guardian: now(addr.deployer),
      // The risk council pauses (fast pause); the pinned justfile leaves `unpause` to ADMIN, so the deployer unpauses.
      pauser: [...now(addr.deployer), ...now(addr["risk-council"])],
      upgrader: now(addr.deployer),
    },
  };
  fs.writeFileSync(join(net, "config.json"), JSON.stringify(config, null, 2));
  logged(log, "just", ["deploy-all"], { cwd: join(work, "deployments"), env });
  const addresses = readJson<Addresses>(join(net, "addresses.json"))!;
  // shortcut: the pinned justfile predates pipeline-stellar-contracts #47 ("Credit policy v2"), which maps draw_loan and
  // rollover to RISK_COUNCIL; remap them as the deployed AccessManager does. Drop this once the pin includes #47 (acd296d).
  logged(log, "stellar", ["contract", "invoke", "--id", addresses.access_manager, "--source-account", "deployer", "--network", "e2e", "--", "set_target_function_role", "--target", addresses.loan_registry, "--functions", '["draw_loan","rollover"]', "--role", "RISK_COUNCIL", "--caller", addr.deployer], { env });
  const expiration = startLedger + Number(config.allowance_ttl);
  logged(log, "stellar", ["contract", "invoke", "--id", addresses.usdc, "--source-account", "deployer", "--network", "e2e", "--", "approve", "--from", addr.deployer, "--spender", addresses.withdrawal_queue, "--amount", "100000000000000", "--live_until_ledger", String(expiration)], { env });
  // The LP app's e2e test wallet (lp-browser) starts with 1000 USDC; the app opens the PLUSD trustline itself.
  const usdc = `USDC:${addr["usdc-issuer"]}`;
  logged(log, "stellar", ["tx", "new", "change-trust", "--source-account", "lp-browser", "--line", usdc, "--network", "e2e"], { env });
  logged(log, "stellar", ["tx", "new", "payment", "--source-account", "usdc-issuer", "--destination", addr["lp-browser"], "--asset", usdc, "--amount", "10000000000", "--network", "e2e"], { env });
  const secret = (n: string) => stellar("keys", "secret", n);
  const accounts: Accounts = {
    issuer: addr.deployer,
    verifierSecret: secret("verifier"),
    relayerSecret: secret("relayer"),
    depositCustodian: FORDEFI.stellar.vault.publicKey(),
    withdrawalCustodian: addr.deployer,
    capitalWallet: addr.capital,
    browserLpSecret: secret("lp-browser"),
    usdcIssuer: addr["usdc-issuer"],
  };
  return { addresses, accounts };
}

function jwtPair() {
  const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  return {
    privatePem: privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
    publicPem: publicKey.export({ type: "spki", format: "pem" }).toString(),
  };
}

export function assertGuarded(env: Record<string, string>, network?: GuardNetwork) {
  const violations = guard({ env, generated: env, postgresPort: PORTS.postgres, network });
  if (violations.length) throw new E2EError(`guard refused the generated env:\n  ${violations.join("\n  ")}`);
}

export function viteArgs(tag: string, app: "frontend" | "trustee", port: number) {
  return [join(REPO, "node_modules/.bin/vite"), "--config", join(HERE,"vite.e2e.config.mts"), "--port", String(port), "--strictPort", "--mode", `e2e-${app}`];
}

/** stacks/<tag>/env.json; on mainnet without the signer seeds and the vendor key, which reach api and worker by their environment only. */
export function envJson(env: Record<string, string>, mainnet?: MainnetConfig): Record<string, string> {
  const secrets = mainnet ? mainnetSecrets(mainnet) : [];
  return Object.fromEntries(Object.entries(env).filter(([, v]) => !secrets.includes(v)));
}

/** The api's env: on mainnet without the real Fordefi and routing env, which only the worker reads. */
export function apiEnv(env: Record<string, string>, mainnet?: MainnetConfig): Record<string, string> {
  const workerOnly = new Set(mainnet ? Object.keys(mainnet.fordefi) : []);
  return Object.fromEntries(Object.entries(env).filter(([k]) => !workerOnly.has(k)));
}

/** stellar-mainnet: no quickstart and no deploy; the stack points at the contracts the owner deployed on mainnet. */
export async function up(tag: string, reclaim: boolean, chains: readonly Chain[] = CHAINS, mainnet?: MainnetConfig) {
  const t0 = Date.now();
  const dir = stackDir(tag);
  const stellar = chains.includes("stellar") && !mainnet;
  const evm = chains.includes("evm");
  acquireStackLock(tag, reclaim);
  try {
    assertPortsFree();
  } catch (e) {
    fs.rmSync(lockPath(), { force: true });
    throw e;
  }
  const contracts = stellar ? await ensureContracts(STELLAR_CONTRACTS) : "";
  const evmContracts = evm ? await ensureContracts(EVM_CONTRACTS_SOURCE) : "";
  const mnemonic = evm ? generateMnemonic(english) : "";
  fs.mkdirSync(join(dir, "logs"), { recursive: true });
  const infra: [string, () => Promise<boolean>][] = [
    ["postgres", async () => pgReady(tag)],
    ["minio", () => http(`http://localhost:${PORTS.minio}/minio/health/live`)],
  ];
  if (stellar) infra.push(["stellar", stellarHealthy]);
  if (evm) infra.push(["anvil", anvilHealthy]);
  logged(join(dir, "logs", "compose.log"), "docker", ["compose", "-f", COMPOSE, "up", "-d", ...infra.map(([svc]) => svc)], { env: composeEnv(tag, mnemonic) });
  const containerLog = (svc: string) => {
    const log = join(dir, "logs", `${svc}.log`);
    spawnSync("sh", ["-c", `docker compose -f "${COMPOSE}" logs ${svc} > "${log}" 2>&1`], { env: composeEnv(tag) });
    return log;
  };
  for (const [svc, probe] of infra) await waitFor(svc, join(dir, "logs", `${svc}.log`), probe).catch((e) => (containerLog(svc), Promise.reject(e)));
  sh("docker", ["compose", "-f", COMPOSE, "exec", "-T", "minio", "sh", "-c", `mc alias set l http://localhost:9000 ${SPACES.key} ${SPACES.secret} && mc mb -p l/${SPACES.bucket} && mc anonymous set download l/${SPACES.bucket}/ipfs`], { env: composeEnv(tag) });

  const startLedger = stellar ? await deployStartLedger() : mainnet ? await deployStartLedger(mainnet.network.rpc) : 0;
  const stellarDeployment = stellar
    ? { ...(await deployContracts(tag, contracts, startLedger)), startLedger }
    : mainnet && { addresses: mainnet.addresses, accounts: mainnet.accounts, startLedger };
  const evmDeployment = evm ? await deployEvmContracts(tag, evmContracts, mnemonic) : undefined;
  const env = generateEnv({ ports: PORTS, jwt: jwtPair(), stellar: stellarDeployment, evm: evmDeployment, network: mainnet?.network, intercepta: mainnet?.intercepta, fordefi: mainnet?.fordefi });
  assertGuarded(env, mainnet && guardNetwork(mainnet));
  fs.writeFileSync(join(dir, "env.json"), JSON.stringify(envJson(env, mainnet), null, 2), { mode: 0o600 });
  const vite = Object.entries(env).filter(([k]) => k.startsWith("VITE_"));
  const wallet = Object.entries(env).filter(([k]) => k === "E2E_WALLET_SECRET" || k === "E2E_EVM_WALLET_KEY");
  // The console's test wallet signs actions as the stack's `trustee` key (the contract roles); sign-in is by email (#2710).
  const operator = [
    ...(stellar ? [["E2E_WALLET_SECRET", stackKey(tag, "trustee").secret()]] : []),
    ...(evm ? [["E2E_EVM_WALLET_KEY", env.E2E_EVM_TRUSTEE_KEY]] : []),
  ];
  const envFiles = { frontend: [...vite, ...wallet], trustee: [...vite, ...operator] };
  for (const [app, vars] of Object.entries(envFiles)) fs.writeFileSync(join(dir, `.env.e2e-${app}`), vars.map(([k, v]) => `${k}=${v}`).join("\n") + "\n", { mode: 0o600 });
  fs.mkdirSync(join(dir, "ipfs"), { recursive: true });

  logged(join(dir, "logs", "build.log"), "cargo", ["build", "-p", "pipeline-api", "-p", "pipeline-worker"], { cwd: REPO });
  const bin = join(REPO, "target", "debug");
  const viteEnv = { ...Object.fromEntries(vite), E2E_VITE_ENV_DIR: dir };
  const services: [string, ReturnType<typeof startService>, () => Promise<boolean>][] = [];
  const start = (name: string, cmd: string, args: string[], e: Record<string, string>, probe: (pid: number) => () => Promise<boolean>, cwd?: string) => {
    const s = startService(tag, name, cmd, args, e, cwd);
    services.push([name, s, probe(s.pid)]);
  };
  start("fakes", process.execPath, [join(REPO, "node_modules/.bin/tsx"), join(HERE,"fakes.ts"), String(PORTS.fakes), join(dir, "ipfs"), `http://localhost:${PORTS.minio}/${SPACES.bucket}/ipfs`], {}, () => () => http(`http://localhost:${PORTS.fakes}/health`));
  start("api", join(bin, "pipeline-api"), [], apiEnv(env, mainnet), () => async () => (await fetch(`http://localhost:${PORTS.api}/v1/stats`)).status === 200); // public, reads the database
  start("worker", join(bin, "pipeline-worker"), [], env, alive);
  start("lp", process.execPath, viteArgs(tag, "frontend", PORTS.lp), { ...viteEnv, E2E_VITE_APP: "frontend" }, () => () => http(`http://localhost:${PORTS.lp}/`), join(REPO, "packages/frontend"));
  start("trustee", process.execPath, viteArgs(tag, "trustee", PORTS.trustee), { ...viteEnv, E2E_VITE_APP: "trustee" }, () => () => http(`http://localhost:${PORTS.trustee}/`), join(REPO, "packages/trustee"));
  for (const [name, s, probe] of services) {
    await waitFor(name, s.log, probe);
    console.log(`✅ ${name} healthy`);
  }
  // anvil stamps each block at least a second after the last, so a fast deploy leaves the chain ahead of the clock, and the API hides events from the future.
  if (evm)
    await waitFor("anvil's clock", join(dir, "logs", "evm-deploy.log"), async () => {
      const block = await jsonRpc<{ timestamp: string }>(`http://localhost:${PORTS.evm}`, "eth_getBlockByNumber", ["latest", false]);
      return block !== undefined && Number(block.timestamp) * 1000 <= Date.now();
    });
  const state = {
    tag,
    chains,
    ...(mainnet && { network: "mainnet" }),
    contracts: { ...(stellar && { stellar: STELLAR_CONTRACTS.ref }), ...(evm && { evm: EVM_CONTRACTS_SOURCE.ref }) },
    durations: { up: Math.round((Date.now() - t0) / 1000) },
    startedAt: new Date(t0).toISOString(),
    ports: PORTS,
  };
  fs.writeFileSync(join(dir, "state.json"), JSON.stringify(state, null, 2));
  console.log(`stack ${tag} up in ${state.durations.up}s: api http://localhost:${PORTS.api}, lp http://localhost:${PORTS.lp}, trustee http://localhost:${PORTS.trustee}`);
}

export function down(tag: string) {
  const dir = stackDir(tag);
  for (const f of fs.existsSync(join(dir, "pids")) ? fs.readdirSync(join(dir, "pids")) : []) {
    const pid = Number(fs.readFileSync(join(dir, "pids", f), "utf8"));
    for (const target of [-pid, pid]) {
      try {
        process.kill(target, "SIGKILL");
      } catch {
        /* already gone */
      }
    }
  }
  const docker = (...args: string[]) => spawnSync("docker", args, { encoding: "utf8" }).stdout?.split("\n").filter(Boolean) ?? [];
  const ids = docker("ps", "-aq", "--filter", `label=${LABEL}=${tag}`);
  if (ids.length) docker("rm", "-fv", ...ids);
  const vols = docker("volume", "ls", "-q", "--filter", `label=${LABEL}=${tag}`);
  if (vols.length) docker("volume", "rm", "-f", ...vols);
  const nets = docker("network", "ls", "-q", "--filter", `label=${LABEL}=${tag}`);
  if (nets.length) docker("network", "rm", ...nets);
  if (fs.existsSync(join(dir, "result.json"))) {
    fs.mkdirSync(join(e2eHome(), "results"), { recursive: true });
    fs.copyFileSync(join(dir, "result.json"), join(e2eHome(), "results", `${tag}.json`));
  }
  fs.rmSync(dir, { recursive: true, force: true });
  if (fs.existsSync(lockPath()) && fs.readFileSync(lockPath(), "utf8").trim() === tag) fs.rmSync(lockPath());
  console.log(`stack ${tag} down`);
}

export function parseArgs(argv: string[]) {
  const [cmd, ...rest] = argv;
  const flags = new Set(rest.filter((a) => a.startsWith("--") && !["--tag", "--chains", "--network"].includes(a)));
  const value = (flag: string) => (rest.includes(flag) ? rest[rest.indexOf(flag) + 1] : undefined);
  const tag = value("--tag");
  const known = new Set(["--reclaim", "--prepare", "--dry-run"]);
  for (const f of flags) if (!known.has(f)) throw new E2EError(`unknown flag ${f}`);
  if (cmd !== "up" && cmd !== "down") throw new E2EError("usage: stack.ts up|down [--tag <tag>] [--chains stellar,evm] [--network local|mainnet] [--dry-run] [--reclaim] [--prepare]");
  if (!flags.has("--prepare") && !tag) throw new E2EError("--tag <tag> is required");
  const chains = rest.includes("--chains") ? (value("--chains") ?? "").split(",").map((c) => c.trim()) : [...CHAINS];
  for (const c of chains) if (!(CHAINS as readonly string[]).includes(c)) throw new E2EError(`--chains takes ${CHAINS.join(",")}; got "${c}"`);
  const network = rest.includes("--network") ? value("--network") : "local";
  if (network !== "local" && network !== "mainnet") throw new E2EError(`--network takes local or mainnet; got "${network}"`);
  if (network === "mainnet" && chains.join() !== "stellar") throw new E2EError("--network mainnet runs the Stellar chain only: pass --chains stellar");
  if (flags.has("--dry-run") && network !== "mainnet") throw new E2EError("--dry-run is the readiness check of --network mainnet");
  return { cmd, tag, reclaim: flags.has("--reclaim"), prepare: flags.has("--prepare"), chains: CHAINS.filter((c) => chains.includes(c)), network, dryRun: flags.has("--dry-run") };
}

async function main() {
  const a = parseArgs(process.argv.slice(2));
  if (a.tag) stackDir(a.tag);
  if (a.prepare) return prepare();
  if (a.cmd === "down") return down(a.tag!);
  const mainnet = a.network === "mainnet" ? loadMainnetConfig() : undefined;
  if (mainnet) {
    const failures = await readiness(mainnet);
    if (failures.length) throw new E2EError(`stellar-mainnet is not ready:\n  ${failures.join("\n  ")}`);
    if (a.dryRun) return console.log("stellar-mainnet ready; no stack started (--dry-run)");
  }
  try {
    await up(a.tag!, a.reclaim, a.chains, mainnet);
  } catch (e) {
    if (e instanceof E2EError && /holds|is taken/.test(e.message)) throw e;
    console.error(`up failed; the partial stack is left for inspection — tear it down with: scripts/e2e/down.sh --tag ${a.tag}`);
    throw e;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  main().catch((e) => {
    console.error(`❌ ${errorMessage(e)}`);
    process.exit(e instanceof E2EError ? e.code : 2);
  });
