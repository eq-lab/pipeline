// Unit tests of the stellar-mainnet profile without mainnet: config, guard, readiness against a local fake, run selection; see docs/e2e.md "Stellar mainnet profile".

import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, it } from "node:test";
import { Asset, Keypair, StrKey } from "@stellar/stellar-sdk";
import type { Journey } from "./lib/journey";
import { generateEnv, PORTS } from "./lib/env";
import { guard, MAINNET_PASSPHRASE } from "./lib/guard";
import { CONTRACT_VARS, guardNetwork, instanceKey, loadMainnetConfig, readiness, type MainnetConfig } from "./lib/mainnet";
import { stackDir } from "./lib/stack";
import { run } from "./run";
import { apiEnv, envJson, parseArgs } from "./stack";

const home = mkdtempSync(join(tmpdir(), "e2e-mainnet-"));
process.env.E2E_HOME = home;
after(() => rmSync(home, { recursive: true, force: true }));

const usdcIssuer = Keypair.random().publicKey();
const contract = () => StrKey.encodeContract(randomBytes(32));
const lp = Keypair.random();
const owner: Record<string, string> = {
  E2E_MAINNET_CONFIRM: "yes",
  E2E_MAINNET_RPC_URL: "https://rpc.example.org",
  E2E_MAINNET_HORIZON_URL: "https://horizon.example.org",
  ...Object.fromEntries(Object.values(CONTRACT_VARS).map((name) => [name, contract()])),
  E2E_MAINNET_USDC_ID: new Asset("USDC", usdcIssuer).contractId(MAINNET_PASSPHRASE),
  E2E_MAINNET_PLUSD_ISSUER: Keypair.random().publicKey(),
  E2E_MAINNET_DEPOSIT_CUSTODIAN: Keypair.random().publicKey(),
  E2E_MAINNET_WITHDRAWAL_CUSTODIAN: Keypair.random().publicKey(),
  E2E_MAINNET_CAPITAL_WALLET: Keypair.random().publicKey(),
  E2E_MAINNET_VERIFIER_SECRET: Keypair.random().secret(),
  E2E_MAINNET_RELAYER_SECRET: Keypair.random().secret(),
  E2E_MAINNET_LP_SECRET: lp.secret(),
  INTERCEPTA_API_KEY: "owner-intercepta-key",
  FORDEFI_API_USER_TOKEN: "owner-fordefi-token",
  FORDEFI_API_SIGNING_KEY: "-----BEGIN PRIVATE KEY----- owner-fordefi-key",
  E2E_MAINNET_FORDEFI_VAULT_ID: "0b9e5d4c-1f2a-4c3b-8d7e-6a5f4e3d2c1b",
  E2E_MAINNET_FORDEFI_VAULT_ADDRESS: Keypair.random().publicKey(),
  E2E_MAINNET_FORDEFI_CHAIN: "stellar_mainnet",
  E2E_MAINNET_ROUTING_ASSET: `USDC:${usdcIssuer}`,
  E2E_MAINNET_ROUTING_CLEAN_WALLET: Keypair.random().publicKey(),
  E2E_MAINNET_ROUTING_FLAGGED_WALLET: Keypair.random().publicKey(),
};

describe("stellar-mainnet config", () => {
  it("refuses to run without E2E_MAINNET_CONFIRM=yes, even when the env file sets it", () => {
    const file = join(home, "confirm.env");
    writeFileSync(file, "E2E_MAINNET_CONFIRM=yes\n");
    assert.throws(() => loadMainnetConfig({ ...owner, E2E_MAINNET_CONFIRM: undefined, E2E_MAINNET_ENV_FILE: file }), /E2E_MAINNET_CONFIRM=yes/);
  });

  it("lists every missing or malformed variable and echoes no value", () => {
    const bad = { E2E_MAINNET_CONFIRM: "yes", E2E_MAINNET_LP_SECRET: "SNOTASEED-but-private", E2E_MAINNET_RPC_URL: "http://rpc.example.org" };
    let error = "";
    try {
      loadMainnetConfig(bad);
    } catch (e) {
      error = (e as Error).message;
    }
    for (const name of [...Object.values(CONTRACT_VARS), "E2E_MAINNET_HORIZON_URL", "E2E_MAINNET_VERIFIER_SECRET", "INTERCEPTA_API_KEY", "E2E_MAINNET_PLUSD_ISSUER", "FORDEFI_API_USER_TOKEN", "E2E_MAINNET_ROUTING_ASSET"]) assert.match(error, new RegExp(`${name}: missing`));
    assert.match(error, /E2E_MAINNET_LP_SECRET: not a secret seed/);
    assert.match(error, /E2E_MAINNET_RPC_URL: not an https URL/);
    assert.ok(!error.includes("but-private"), error);
  });

  it("reads the owner's env file under the process env, with 1 USDC amounts by default", () => {
    const file = join(home, "owner.env");
    writeFileSync(file, Object.entries(owner).map(([k, v]) => `${k}=${v}`).join("\n") + "\nE2E_MAINNET_DEPOSIT_USDC=5\n");
    const c = loadMainnetConfig({ E2E_MAINNET_CONFIRM: "yes", E2E_MAINNET_ENV_FILE: file, E2E_MAINNET_DEPOSIT_USDC: "2.5" });
    assert.deepEqual(c.amounts, { deposit: 25_000_000n, withdrawal: 10_000_000n });
    assert.equal(c.lp.publicKey(), lp.publicKey());
  });

  it("refuses Fordefi and routing values the worker would refuse at startup", () => {
    let error = "";
    try {
      loadMainnetConfig({ ...owner, E2E_MAINNET_FORDEFI_VAULT_ID: "vault-id", E2E_MAINNET_FORDEFI_CHAIN: "evm_ethereum_mainnet", E2E_MAINNET_ROUTING_ASSET: "USDC", E2E_MAINNET_ROUTING_FLAGGED_WALLET: owner.E2E_MAINNET_ROUTING_CLEAN_WALLET, FORDEFI_API_SIGNING_KEY: "secret-not-pem" });
    } catch (e) {
      error = (e as Error).message;
    }
    for (const name of ["E2E_MAINNET_FORDEFI_VAULT_ID: not", "E2E_MAINNET_FORDEFI_CHAIN: not", "E2E_MAINNET_ROUTING_ASSET: not", "E2E_MAINNET_ROUTING_FLAGGED_WALLET: the same", "FORDEFI_API_SIGNING_KEY: not"]) assert.ok(error.includes(name), error);
    assert.ok(!error.includes("secret-not-pem"), error);
  });

  it("never withdraws more than it deposits", () => {
    assert.throws(() => loadMainnetConfig({ ...owner, E2E_MAINNET_DEPOSIT_USDC: "1", E2E_MAINNET_WITHDRAWAL_PLUSD: "1.0000001" }), /WITHDRAWAL_PLUSD: more than/);
    assert.throws(() => loadMainnetConfig({ ...owner, E2E_MAINNET_DEPOSIT_USDC: "0" }), /DEPOSIT_USDC: not a positive amount/);
  });
});

describe("stellar-mainnet guard", () => {
  const c = loadMainnetConfig(owner);
  const env = generateEnv({ ports: PORTS, jwt: { privatePem: "p", publicPem: "q" }, stellar: { addresses: c.addresses, accounts: c.accounts, startLedger: 1 }, network: c.network, intercepta: c.intercepta, fordefi: c.fordefi });
  const net = guardNetwork(c);

  it("accepts the mainnet env: chain 99000002, the mainnet passphrase, the configured hosts, real Intercepta", () => {
    assert.deepEqual(guard({ env, generated: env, postgresPort: PORTS.postgres, network: net }), []);
    assert.equal(env.CHAINS, "99000002");
    assert.equal(env.CHAIN_99000002_STELLAR_NETWORK_PASSPHRASE, MAINNET_PASSPHRASE);
    assert.equal(env.INTERCEPTA_BASE_URL, "https://api.web3antivirus.io/api/public");
    assert.equal(env.E2E_WALLET_SECRET, undefined);
    assert.deepEqual([env.VITE_STELLAR_CLEAN_WALLET_ID, apiEnv(env, c).CHAIN_99000002_API_STELLAR_CUSTODY_ADDRESSES], [owner.E2E_MAINNET_ROUTING_CLEAN_WALLET, owner.E2E_MAINNET_ROUTING_CLEAN_WALLET]);
  });

  it("still refuses any other host, a remote database, and the local guard refuses mainnet altogether", () => {
    const refused = (over: Record<string, string>) => guard({ env: { ...env, ...over }, postgresPort: PORTS.postgres, network: net });
    assert.match(refused({ SUMSUB_BASE_URL: "https://api.sumsub.com" }).join(), /api\.sumsub\.com is not localhost/);
    assert.match(refused({ DATABASE_URL: "postgres://u:p@rpc.example.org:54329/pipeline_e2e" }).join(), /database must be localhost/);
    assert.match(refused({ CHAIN_99000002_STELLAR_NETWORK_PASSPHRASE: "Test SDF Network ; September 2015" }).join(), /not "Public Global/);
    assert.match(guard({ env, postgresPort: PORTS.postgres }).join(), /chain 99000002 is not a local chain/);
  });

  it("keeps the signer seeds and the vendor key out of env.json, though api and worker get them", () => {
    const written = JSON.stringify(envJson(env, c));
    for (const s of [c.intercepta.key, c.accounts.verifierSecret, c.accounts.relayerSecret, c.lp.secret(), c.fordefi.FORDEFI_API_USER_TOKEN]) assert.ok(!written.includes(s));
    assert.ok(!written.includes("owner-fordefi-key"));
    assert.equal(env.FORDEFI_API_USER_TOKEN, "owner-fordefi-token");
    assert.equal(env.CHAIN_99000002_DEPOSIT_ROUTING_ASSET, owner.E2E_MAINNET_ROUTING_ASSET);
    assert.equal(env.FORDEFI_BASE_URL, undefined);
    assert.equal(env.CHAIN_99000002_RELAYER_STELLAR_SIGNER_SECRET, c.accounts.relayerSecret);
    assert.equal(envJson(env, c).CHAIN_99000002_API_STELLAR_DM_CONTRACT_ID, c.addresses.deposit_manager);
  });

  it("gives the real Fordefi and routing env to the worker only, not to the api", () => {
    const api = apiEnv(env, c);
    assert.deepEqual(Object.keys(api).filter((k) => /FORDEFI|DEPOSIT_ROUTING/.test(k)), []);
    assert.ok(!JSON.stringify(api).includes("owner-fordefi"));
    assert.equal(api.CHAIN_99000002_API_STELLAR_DM_CONTRACT_ID, c.addresses.deposit_manager);
    assert.deepEqual(apiEnv(env), env);
  });
});

describe("stellar-mainnet readiness against a local fake", { timeout: 30_000 }, () => {
  let missing = new Set<string>();
  let passphrase = MAINNET_PASSPHRASE;
  let usdcBalance = "10.0000000";
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (b: Buffer) => chunks.push(b)).on("end", () => {
      const reply = (status: number, body: unknown) => res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body));
      const url = req.url ?? "/";
      if (req.method === "POST" && url === "/rpc") {
        const { method, params } = JSON.parse(Buffer.concat(chunks).toString());
        if (method === "getHealth") return reply(200, { result: { status: "healthy" } });
        if (method === "getNetwork") return reply(200, { result: { passphrase } });
        if (method === "getLedgerEntries") return reply(200, { result: { entries: (params.keys as string[]).filter((k) => !missing.has(k)).map((key) => ({ key })) } });
      }
      if (url === "/horizon") return reply(200, { network_passphrase: passphrase });
      if (url === `/horizon/accounts/${lp.publicKey()}`)
        return reply(200, {
          subentry_count: 2,
          balances: [
            { asset_type: "credit_alphanum4", asset_code: "USDC", asset_issuer: usdcIssuer, balance: usdcBalance },
            { asset_type: "credit_alphanum12", asset_code: "PLUSD", asset_issuer: owner.E2E_MAINNET_PLUSD_ISSUER, balance: "0.0000000" },
            { asset_type: "native", balance: "5.0000000" },
          ],
        });
      if (url === `/intercepta/v2/extension/stellar/account/${lp.publicKey()}/quick-scan`) return reply(req.headers["x-api-key"] === owner.INTERCEPTA_API_KEY ? 200 : 403, { toxicScore: 0 });
      reply(404, {});
    });
  });
  after(() => server.close());
  const config = async (): Promise<MainnetConfig> => {
    if (!server.listening) await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const c = loadMainnetConfig(owner);
    return { ...c, network: { ...c.network, rpc: `${base}/rpc`, horizon: `${base}/horizon` }, intercepta: { ...c.intercepta, url: `${base}/intercepta` } };
  };
  const quiet = () => {};

  it("passes when config, RPC, Horizon, contracts, the LP and Intercepta are in order", async () => {
    assert.deepEqual(await readiness(await config(), quiet), []);
  });

  it("names every problem: wrong network, an undeployed contract, an unfunded LP, a refused key", async () => {
    const c = await config();
    passphrase = "Test SDF Network ; September 2015";
    usdcBalance = "0.5000000";
    missing = new Set([instanceKey(c.addresses.minter)]);
    const failures = await readiness({ ...c, intercepta: { ...c.intercepta, key: "wrong" } }, quiet);
    passphrase = MAINNET_PASSPHRASE;
    usdcBalance = "10.0000000";
    missing = new Set();
    const text = failures.join("\n");
    assert.match(text, /Soroban RPC: network "Test SDF/);
    assert.match(text, /Horizon: network "Test SDF/);
    assert.match(text, new RegExp(`contracts: not deployed: E2E_MAINNET_MINTER_ID=${c.addresses.minter}`));
    assert.match(text, /holds 0.5000000 USDC, the deposit is 1/);
    assert.match(text, /Intercepta: Quick Scan .*HTTP 403/);
    assert.ok(!text.includes(owner.INTERCEPTA_API_KEY));
  });
});

describe("stellar-mainnet selection", { timeout: 30_000 }, () => {
  const journey = (name: string, network?: "mainnet"): Journey => ({ chain: "stellar", name, network, steps: [{ name: "mark", run: ({ recorded }) => void (recorded[name] = true) }], checks: [] });
  const stack = (tag: string, state: object) => {
    mkdirSync(stackDir(tag), { recursive: true });
    writeFileSync(join(stackDir(tag), "state.json"), JSON.stringify(state));
  };

  it("plays only mainnet journeys on a mainnet stack and never them on a local one", async () => {
    writeFileSync(join(home, "mainnet.env"), Object.entries(owner).map(([k, v]) => `${k}=${v}`).join("\n"));
    stack("main", { tag: "main", network: "mainnet", mainnetEnvFile: join(home, "mainnet.env") });
    stack("loc", { tag: "loc" });
    const all = [journey("lp"), journey("mainnet", "mainnet")];
    assert.equal(await run(["--tag", "main"], all), 0);
    assert.equal(await run(["--tag", "loc"], all), 0);
    const recorded = (tag: string) => JSON.parse(readFileSync(join(stackDir(tag), "run.json"), "utf8")).recorded;
    assert.deepEqual(recorded("main"), { mainnet: true });
    assert.deepEqual(recorded("loc"), { lp: true });
    assert.equal(await run(["--tag", "main", "--journeys", "lp"], all), 2);
  });

  it("up.sh: mainnet runs the Stellar chain only, and --dry-run belongs to it", () => {
    assert.equal(parseArgs(["up", "--tag", "m", "--chains", "stellar", "--network", "mainnet", "--dry-run"]).dryRun, true);
    assert.throws(() => parseArgs(["up", "--tag", "m", "--network", "mainnet"]), /--chains stellar/);
    assert.throws(() => parseArgs(["up", "--tag", "m", "--chains", "stellar", "--network", "testnet"]), /local or mainnet/);
    assert.throws(() => parseArgs(["up", "--tag", "m", "--dry-run"]), /--dry-run is the readiness check/);
  });
});
