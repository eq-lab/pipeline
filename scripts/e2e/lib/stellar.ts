// Chain access of the e2e journeys on the local Stellar stack: classic payments, Soroban invoke and read; see docs/e2e.md.

import { execFileSync } from "node:child_process";
import { join } from "node:path";
import {
  Asset,
  Contract,
  Horizon,
  Keypair,
  nativeToScVal,
  Operation,
  rpc,
  scValToNative,
  type Transaction,
  TransactionBuilder,
  type xdr,
} from "@stellar/stellar-sdk";
import { localStellar, PORTS, type StellarNetwork } from "./env";
import { stackDir } from "./stack";

// Inclusion fee bid for every transaction the harness signs: 10000 stroops (0.001 XLM). BASE_FEE (100) is below
// mainnet Soroban's usual inclusion fee (~200) and was rejected with txInsufficientFee (stellar-mainnet e2e, 2026-12-04).
const HARNESS_FEE = "10000";

let net = localStellar(PORTS);
let chosen = false;
let soroban = new rpc.Server(net.rpc, { allowHttp: true });
let horizon = new Horizon.Server(net.horizon, { allowHttp: true });

/** Points the chain access at another network (the stellar-mainnet journey); once per process, so a run never mixes networks. */
export function useNetwork(n: StellarNetwork): void {
  if (chosen && JSON.stringify(n) !== JSON.stringify(net)) throw new Error(`chain access already uses ${net.rpc}`);
  [net, chosen] = [n, true];
  soroban = new rpc.Server(n.rpc, { allowHttp: n.rpc.startsWith("http:") });
  horizon = new Horizon.Server(n.horizon, { allowHttp: n.horizon.startsWith("http:") });
}

export const addr = (a: string) => nativeToScVal(a, { type: "address" });
export const i128 = (n: bigint) => nativeToScVal(n, { type: "i128" });
export const u128 = (n: bigint) => nativeToScVal(n, { type: "u128" });
export const u64 = (n: bigint) => nativeToScVal(n, { type: "u64" });
export const bytes = (hex: string) => nativeToScVal(Buffer.from(hex.replace(/^0x/, ""), "hex"));

/**
 * Env for a `stellar` or `just` call on a stack: the CLI keeps its keys under stacks/<tag>/stellar, not ~/.config/stellar.
 * XDG_CONFIG_HOME is the variable `stellar --help` documents; STELLAR_CONFIG_HOME (undocumented in 30.0.1) wins over it,
 * so it is pinned to the same place or a developer's exported one would receive the stack's `keys generate --overwrite`.
 */
export function stackStellarEnv(tag: string, base: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  return { ...base, XDG_CONFIG_HOME: stackDir(tag), STELLAR_CONFIG_HOME: join(stackDir(tag), "stellar") };
}

export function stackKey(tag: string, name: string): Keypair {
  const env = stackStellarEnv(tag);
  return Keypair.fromSecret(execFileSync("stellar", ["keys", "secret", name], { encoding: "utf8", env }).trim());
}

export async function friendbot(account: string): Promise<void> {
  const r = await fetch(`${net.horizon}/friendbot?addr=${account}`);
  if (!r.ok) throw new Error(`friendbot ${account}: ${r.status}`);
  for (let i = 0; i < 30 && (await fetch(`${net.horizon}/accounts/${account}`)).status === 404; i++) await new Promise((r) => setTimeout(r, 1000));
}

export async function classic(source: Keypair, ops: xdr.Operation[], signers: Keypair[] = [source]): Promise<void> {
  const account = await horizon.loadAccount(source.publicKey());
  const builder = new TransactionBuilder(account, { fee: HARNESS_FEE, networkPassphrase: net.passphrase }).setTimeout(60);
  for (const op of ops) builder.addOperation(op);
  const tx = builder.build();
  tx.sign(...signers);
  await horizon.submitTransaction(tx);
}

export const trust = (asset: Asset) => Operation.changeTrust({ asset });
export const pay = (destination: string, asset: Asset, raw: bigint) =>
  Operation.payment({ destination, asset, amount: (Number(raw) / 1e7).toFixed(7) });

/** Contract error code of a failed simulation or transaction ("Error(Contract, #12)"), or undefined. */
export const contractError = (message: string) => /Error\(Contract, #(\d+)\)/.exec(message)?.[1];

let lastWrite = 0;
// Raw JSON-RPC: SDK 15.1 cannot decode the protocol-30 ledger header that getLatestLedger returns.
const latestLedger = async () =>
  (
    (await (
      await fetch(net.rpc, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "getLatestLedger" }) })
    ).json()) as { result: { sequence: number } }
  ).result.sequence;

export const invoke = (signer: Keypair, contractId: string, fn: string, args: xdr.ScVal[]): Promise<unknown> =>
  submit(signer, new Contract(contractId).call(fn, ...args), fn);

/** Simulates, signs and sends one Soroban operation; the return value as a native value. */
export async function submit(signer: Keypair, op: xdr.Operation, fn: string): Promise<unknown> {
  return send(signer, await assemble(signer.publicKey(), op, fn), fn);
}

/** The simulated, unsigned transaction of one Soroban operation at the source's next sequence number. */
export async function assemble(source: string, op: xdr.Operation, fn: string): Promise<Transaction> {
  // Simulated in the ledger of the previous write, a per-ledger key (sPLUSD's HolderCheckpoint) lands outside the footprint.
  while ((await latestLedger()) <= lastWrite) await new Promise((r) => setTimeout(r, 250));
  const account = await soroban.getAccount(source);
  const tx = new TransactionBuilder(account, { fee: HARNESS_FEE, networkPassphrase: net.passphrase }).addOperation(op).setTimeout(60).build();
  const sim = await soroban.simulateTransaction(tx);
  if (rpc.Api.isSimulationError(sim)) throw new Error(`${fn}: simulation failed: ${sim.error}`);
  return rpc.assembleTransaction(tx, sim).build();
}

export async function send(signer: Keypair, assembled: Transaction | string, fn: string): Promise<unknown> {
  const tx = typeof assembled === "string" ? (TransactionBuilder.fromXDR(assembled, net.passphrase) as Transaction) : assembled;
  tx.sign(signer);
  const sent = await soroban.sendTransaction(tx);
  if (sent.status === "ERROR") throw new Error(`${fn}: send failed: ${sent.errorResult?.result().switch().name}`);
  const done = await soroban.pollTransaction(sent.hash, { attempts: 60, sleepStrategy: () => 500 });
  if (done.status !== "SUCCESS") throw new Error(`${fn}: transaction ${sent.hash} ${done.status}`);
  lastWrite = done.ledger;
  return done.returnValue === undefined ? undefined : scValToNative(done.returnValue);
}

export async function read<T>(source: string, contractId: string, fn: string, args: xdr.ScVal[] = []): Promise<T> {
  const account = await soroban.getAccount(source);
  const tx = new TransactionBuilder(account, { fee: HARNESS_FEE, networkPassphrase: net.passphrase })
    .addOperation(new Contract(contractId).call(fn, ...args))
    .setTimeout(60)
    .build();
  const sim = await soroban.simulateTransaction(tx);
  if (rpc.Api.isSimulationError(sim)) throw new Error(`${fn}: simulation failed: ${sim.error}`);
  return scValToNative(sim.result!.retval) as T;
}

export { Asset, Contract, Keypair, Operation };
