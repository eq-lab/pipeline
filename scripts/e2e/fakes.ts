// Local stand-ins for Sumsub, Intercepta AML and KYT (EVM and Stellar), Fordefi, MetalpriceAPI and the IPFS gateway, plus the signed Sumsub webhook helper; see docs/e2e.md "Fakes".

import { createHash, createHmac, randomUUID, verify } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { createServer, type IncomingHttpHeaders, type Server } from "node:http";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import { Keypair, TransactionBuilder, type Transaction } from "@stellar/stellar-sdk";
import { encodeFunctionData, isAddress, parseAbi, toHex } from "viem";
import { PORTS } from "./lib/env";
import { FORDEFI } from "./lib/fordefi";
import { EVM_CHAIN_ID, STANDALONE_PASSPHRASE } from "./lib/guard";

const json = (body: unknown) => ({ status: 200, body: JSON.stringify(body), type: "application/json" });

type Reply = { status: number; body: string | Buffer; type: string; delayMs?: number };

const FIXTURES = fileURLToPath(new URL("../../packages/shared/tests/fixtures/", import.meta.url));
const INTERCEPTA_FIXTURES = join(FIXTURES, "intercepta");
const synthetic = (n: string) => `0xe2e${n.padStart(37, "0")}`;

export const stellarSubject = (name: string) => Keypair.fromRawEd25519Seed(createHash("sha256").update(`pipeline-e2e-intercepta-${name}`).digest());
const STELLAR_SUBJECTS = ["flagged", "clear", "linkedFlagged", "linkedClear", "serverError", "timeout", "kytFlagged", "kytServerError"] as const;
export const STELLAR_INTERCEPTA = Object.fromEntries(STELLAR_SUBJECTS.map((n) => [n, stellarSubject(n).publicKey()])) as Record<(typeof STELLAR_SUBJECTS)[number], string>;

export const INTERCEPTA = {
  lazarus: "0x098b716b8aaf21512996dc57eb0615e2383e2f96",
  garantex: "0xf4377eda661e04b6dda78969796ed31658d602d4",
  clean: "0xd8da6bf26964af9d7eed9e03e53415d37aa96045",
  fresh: "0xbd90e45e5eb44a8c1ad3f12524848872837ad673",
  serverError: synthetic("500"),
  timeout: synthetic("504"),
  rateLimited: synthetic("429"),
  rateLimitedOnce: synthetic("4291"),
  kytFlagged: "0x1c2f54a19c369737e9c8e24201adedf54bd75a4f",
  routingFlagged: synthetic("4030"),
  kytClear: "0x75bbded46be059da7a3985f1d560c5629abefdf3",
  kytNotFound: synthetic("404"),
  kytServerError: synthetic("503"),
} as const;

const RECORDED: Record<string, string> = {
  [INTERCEPTA.lazarus]: "lazarus-deep",
  [INTERCEPTA.garantex]: "garantex-f437-deep",
  [INTERCEPTA.clean]: "vitalik-deep",
  [STELLAR_INTERCEPTA.flagged]: "stellar-quick-scam",
  [STELLAR_INTERCEPTA.linkedFlagged]: "stellar-quick-scam",
  [STELLAR_INTERCEPTA.clear]: "synthetic-stellar-clear",
  [STELLAR_INTERCEPTA.linkedClear]: "synthetic-stellar-clear",
  [STELLAR_INTERCEPTA.kytFlagged]: "synthetic-stellar-clear",
  [STELLAR_INTERCEPTA.kytServerError]: "synthetic-stellar-clear",
};
const limitedOnce = new Set<string>();
const fixture = (name: string, status = 200) => ({ status, body: readFileSync(join(INTERCEPTA_FIXTURES, `${name}.json`), "utf8"), type: "application/json" });

async function anvilSender(hash: string): Promise<string | undefined> {
  const call = { jsonrpc: "2.0", id: 1, method: "eth_getTransactionByHash", params: [hash] };
  const r = await fetch(`http://localhost:${PORTS.evm}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(call) }).catch(() => undefined);
  const tx = (await r?.json().catch(() => undefined)) as { result?: { from?: string } } | undefined;
  return tx?.result?.from?.toLowerCase();
}

const horizonSource = async (hash: string) => {
  const r = await fetch(`http://localhost:${PORTS.stellar}/transactions/${hash}`).catch(() => undefined);
  return r?.ok ? ((await r.json()) as { source_account?: string }).source_account : undefined;
};

/** Screen Transaction: `chainId=31337` answers by the anvil sender, `chainId=stellar` by the Horizon source account. */
export async function interceptaKyt(
  method: string,
  path: string,
  apiKey: string | undefined,
  query: URLSearchParams,
  body: string,
  senderOf: (hash: string) => Promise<string | undefined> = anvilSender,
  sourceOf: (hash: string) => Promise<string | undefined> = horizonSource,
): Promise<Reply | undefined> {
  if (method !== "POST" || path !== "/intercepta/v2/extension/kyt/transaction") return undefined;
  if (!apiKey) return fixture("nokey-403", 403);
  let hash: unknown;
  try {
    hash = (JSON.parse(body) as { transactionHash?: unknown }).transactionHash;
  } catch {
    hash = undefined;
  }
  if (query.get("chainId") === "stellar") {
    if (typeof hash !== "string" || !/^[0-9a-f]{64}$/i.test(hash)) return fixture("invalid-quick", 400);
    const source = await sourceOf(hash);
    if (!source) return fixture("guide-kyt-404", 404);
    if (source === STELLAR_INTERCEPTA.kytServerError) return { status: 502, body: "Bad Gateway", type: "text/plain" };
    return fixture(source === STELLAR_INTERCEPTA.kytFlagged ? "guide-evm-kyt-high" : "stellar-kyt-hash-low");
  }
  if (query.get("chainId") !== EVM_CHAIN_ID || typeof hash !== "string" || !/^0x[0-9a-fA-F]{64}$/.test(hash))
    return { ...json({ status: 400, response: { statusCode: 400, message: "Bad Request" }, errors: [{ field: "transactionHash", message: "invalid" }] }), status: 400 };
  const sender = await senderOf(hash);
  if (!sender || sender === INTERCEPTA.kytNotFound) return fixture("guide-kyt-404", 404);
  if (sender === INTERCEPTA.kytServerError) return { ...json({ statusCode: 503, message: "INITIATOR_SCREENING_FAILED", code: "INITIATOR_SCREENING_FAILED" }), status: 503 };
  return fixture(sender === INTERCEPTA.kytFlagged || sender === INTERCEPTA.routingFlagged ? "guide-evm-kyt-high" : "guide-evm-kyt-low");
}

/** Address scans (Deep Scan only): EVM `account/{a}/toxic-score`, Stellar `stellar/account/{G|M|C…}/deep-scan`, neither with a query. */
export function intercepta(method: string, path: string, apiKey: string | undefined, query = new URLSearchParams()): Reply | undefined {
  const evm = /^\/intercepta\/v2\/extension\/account\/([^/]+)\/toxic-score$/.exec(path);
  const stellar = /^\/intercepta\/v2\/extension\/stellar\/account\/([^/]+)\/deep-scan$/.exec(path);
  const m = evm ?? stellar;
  if (method !== "GET" || !m) return undefined;
  if (!apiKey) return fixture("nokey-403", 403);
  const address = stellar ? m[1] : m[1].toLowerCase();
  if (stellar ? !/^([GC][A-Z2-7]{55}|M[A-Z2-7]{68})$/.test(address) || query.size > 0 : !/^0x[0-9a-f]{40}$/.test(address) || query.size > 0)
    return fixture(stellar ? "stellar-guide-400" : "invalid-quick", 400);
  if (address === INTERCEPTA.serverError) return { status: 502, body: "Bad Gateway", type: "text/plain" };
  if (address === STELLAR_INTERCEPTA.serverError) return fixture("stellar-guide-503", 503);
  if (address === INTERCEPTA.timeout || address === STELLAR_INTERCEPTA.timeout) return { ...fixture("fresh-quick"), delayMs: 10_000 };
  const firstCall = address === INTERCEPTA.rateLimitedOnce && !limitedOnce.has(address);
  if (firstCall) limitedOnce.add(address);
  if (address === INTERCEPTA.rateLimited || firstCall) return fixture("addr-2659-deep", 429);
  return fixture(RECORDED[address] ?? "fresh-quick");
}

const TRANSACTIONS = "/api/v1/transactions";
const FORDEFI_FIXTURES = join(FIXTURES, "fordefi");
const fordefiFixture = (name: string) => JSON.parse(readFileSync(join(FORDEFI_FIXTURES, `${name}.json`), "utf8")) as Record<string, unknown>;

export type FordefiSend = { chain: "evm"; token: string; to: string; amount: bigint } | { chain: "stellar"; tx: Transaction; amount: bigint; signer: Keypair; quorum?: true };
interface FordefiTx {
  id: string;
  type: string;
  polls: number;
  final: "completed" | "aborted" | "failed";
  hash?: string;
  error?: string;
  /** Role-vault transactions: their Fordefi state, moved by the quorum timer or a rejection. */
  state?: string;
}
const fordefiTxs = new Map<string, FordefiTx>();
const byIdempotence = new Map<string, FordefiTx>();
const ROLE_VAULTS = new Map<string, Keypair>(Object.values(FORDEFI.roles).map((r) => [r.vaultId, r.vault]));
const QUORUM_MS = Number(process.env.E2E_FORDEFI_QUORUM_MS ?? FORDEFI.quorumMs);
const fordefiUsers = new Map<string, string>();
const fordefiGroups = new Map<string, Set<string>>(Object.values(FORDEFI.roles).map((r) => [r.group, new Set()]));

function fordefiParse(raw: string): FordefiSend | string {
  let b: { vault_id?: unknown; signer_type?: unknown; type?: unknown; details?: Record<string, any> };
  try {
    b = JSON.parse(raw);
  } catch {
    return "body is not JSON";
  }
  if (b.signer_type !== "api_signer") return "signer_type must be api_signer";
  const d = b.details ?? {};
  if (b.vault_id === FORDEFI.evm.vaultId) {
    const token = d.asset_identifier?.details?.token?.hex_repr;
    const value = d.value?.value;
    if (b.type !== "evm_transaction" || d.type !== "evm_transfer") return "the EVM vault takes an evm_transaction of type evm_transfer";
    if (!isAddress(d.to ?? "", { strict: false }) || !isAddress(token ?? "", { strict: false }) || !/^\d+$/.test(value ?? "")) return "evm_transfer needs to, asset_identifier.details.token.hex_repr and value.value";
    return { chain: "evm", token, to: d.to, amount: BigInt(value) };
  }
  const roleVault = ROLE_VAULTS.get(String(b.vault_id));
  if (b.vault_id === FORDEFI.stellar.vaultId || roleVault) {
    if (b.type !== "stellar_transaction" || d.type !== "stellar_raw_transaction") return "the Stellar vault takes a stellar_transaction of type stellar_raw_transaction";
    let tx: Transaction;
    try {
      tx = TransactionBuilder.fromXDR(d.xdr_data, STANDALONE_PASSPHRASE) as Transaction;
    } catch {
      return "xdr_data is not a transaction envelope";
    }
    const op = tx.operations[0];
    if (roleVault) {
      if (tx.source !== roleVault.publicKey() || tx.operations.length !== 1 || op.type !== "invokeHostFunction") return "xdr_data must be one Soroban call from the role vault account";
      return { chain: "stellar", tx, amount: 0n, signer: roleVault, quorum: true };
    }
    if (tx.source !== FORDEFI.stellar.vault.publicKey() || tx.operations.length !== 1 || op.type !== "payment") return "xdr_data must be one payment from the vault account";
    return { chain: "stellar", tx, amount: BigInt(op.amount.replace(".", "")), signer: FORDEFI.stellar.vault };
  }
  return `unknown vault_id ${String(b.vault_id)}`;
}

async function anvilRpc(method: string, params: unknown[]): Promise<string> {
  const r = await fetch(`http://localhost:${PORTS.evm}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) });
  const out = (await r.json()) as { result?: string; error?: { message?: string } };
  if (out.error) throw new Error(`${method}: ${out.error.message}`);
  return out.result ?? "";
}

/** The vault's transfer on the local chain: an impersonated ERC-20 transfer on anvil, or the XDR signed by the vault key and submitted to Horizon. */
async function moveOnChain(s: FordefiSend): Promise<string> {
  if (s.chain === "evm") {
    const from = FORDEFI.evm.vault;
    await anvilRpc("anvil_impersonateAccount", [from]);
    await anvilRpc("anvil_setBalance", [from, toHex(10n ** 18n)]);
    const data = encodeFunctionData({ abi: parseAbi(["function transfer(address, uint256) returns (bool)"]), functionName: "transfer", args: [s.to as `0x${string}`, s.amount] });
    return anvilRpc("eth_sendTransaction", [{ from, to: s.token, data }]);
  }
  s.tx.sign(s.signer);
  const r = await fetch(`http://localhost:${PORTS.stellar}/transactions`, { method: "POST", body: new URLSearchParams({ tx: s.tx.toXDR() }) });
  const out = (await r.json()) as { hash?: string; extras?: { result_codes?: unknown } };
  if (!r.ok || !out.hash) throw new Error(`Horizon ${r.status}: ${JSON.stringify(out.extras?.result_codes ?? out)}`);
  return out.hash;
}

function fordefiView(tx: FordefiTx): Record<string, unknown> {
  const created = { ...fordefiFixture("synthetic-evm-created"), id: tx.id, type: tx.type };
  if (tx.state) return { ...created, state: tx.state, hash: tx.hash, error: tx.error };
  if (tx.polls === 0) return created;
  if (tx.polls === 1) return { ...created, state: "pushed_to_blockchain" };
  if (tx.final === "aborted") return { ...fordefiFixture("synthetic-aborted"), id: tx.id, type: tx.type };
  if (tx.final === "failed") return { ...created, state: "failed", error: tx.error };
  return { ...created, state: "completed", hash: tx.hash };
}

function signedBy(body: string, ts: unknown, sig: unknown): boolean {
  if (typeof ts !== "string" || typeof sig !== "string") return false;
  try {
    return verify("sha256", Buffer.from(`${TRANSACTIONS}|${ts}|${body}`), FORDEFI.publicKey, Buffer.from(sig, "base64"));
  } catch {
    return false;
  }
}

/** A role-vault transaction after its group's quorum: signed by the vault and submitted, unless an approver rejected it first. */
async function approve(tx: FordefiTx, send: () => Promise<string>) {
  if (tx.state !== "waiting_for_approval") return;
  tx.state = "pushed_to_blockchain";
  try {
    [tx.hash, tx.state] = [await send(), "completed"];
  } catch (e) {
    [tx.state, tx.error] = ["failed", e instanceof Error ? e.message : String(e)];
  }
}

/** The journeys' hand on the stand-in: `POST /fordefi/e2e/members` sets an email's groups, `POST /fordefi/e2e/transactions/{id}/reject` rejects a pending role-vault transaction. */
function fordefiControl(method: string, path: string, body: string): Reply {
  const fail = (status: number, detail: string) => ({ ...json({ detail }), status });
  const reject = /^\/fordefi\/e2e\/transactions\/([0-9a-f-]{36})\/reject$/.exec(path);
  if (method === "POST" && reject) {
    const tx = fordefiTxs.get(reject[1]);
    if (tx?.state !== "waiting_for_approval") return fail(409, `transaction ${reject[1]} is not waiting for approval`);
    [tx.state, tx.error] = ["aborted", "rejected by an approver"];
    return json(fordefiView(tx));
  }
  if (method !== "POST" || path !== "/fordefi/e2e/members") return fail(404, "not found");
  let m: { email?: unknown; groups?: unknown };
  try {
    m = JSON.parse(body);
  } catch {
    return fail(400, "body is not JSON");
  }
  const groups: unknown[] = Array.isArray(m.groups) ? m.groups : [];
  if (typeof m.email !== "string" || !m.email || !Array.isArray(m.groups) || groups.some((g) => typeof g !== "string" || !fordefiGroups.has(g))) return fail(400, `{ email, groups } with groups among ${[...fordefiGroups.keys()].join(", ")}`);
  const id = fordefiUsers.get(m.email) ?? randomUUID();
  fordefiUsers.set(m.email, id);
  for (const [name, members] of fordefiGroups) members[groups.includes(name) ? "add" : "delete"](id);
  return json({ email: m.email, groups });
}

/** `GET /api/v1/users` and `/api/v1/user-groups`, all on one page, in the live shapes (#2622): membership is on the user (`user_groups`), group items carry no member list. */
function fordefiDirectory(path: string): Reply {
  const group = ([name, members]: [string, Set<string>]) => ({ id: `e2e-${name}`, name, users_count: members.size, admins_count: 0, state: "active" });
  if (path.endsWith("/users")) {
    const users = [...fordefiUsers].map(([email, id]) => ({ id, user_type: "person", state: "active", email, user_groups: [...fordefiGroups].filter(([, members]) => members.has(id)).map(group) }));
    return json({ users, total: users.length, page: 1, size: users.length });
  }
  const groups = [...fordefiGroups].map(group);
  return json({ user_groups: groups, total: groups.length, page: 1, size: groups.length });
}

/** `GET /api/v1/vault-groups` and `/api/v1/vaults`, all on one page, in the live shapes (#2648): one vault group per role vault, permitted to its user group only; the deposit vaults sit in `Default`, open to all. */
function fordefiVaults(path: string): Reply {
  const roles = Object.values(FORDEFI.roles);
  const ref = (id: string, name: string) => ({ id, name });
  const access = (permitted?: string) => (permitted ? { access_type: "permitted", user_groups: [{ id: `e2e-${permitted}`, name: permitted, users_count: fordefiGroups.get(permitted)?.size ?? 0, admins_count: 0, state: "active" }], users: [] } : { access_type: "all" });
  const vaultGroup = (id: string, name: string, count: number, permitted?: string) => ({ id, name, vaults_count: { count, has_more: false }, permissions: { access_permissions: access(permitted) }, owner: null, state: "active" });
  if (path.endsWith("/vault-groups")) {
    const vault_groups = [vaultGroup("e2e-vg-default", "Default", 2), ...roles.map((r) => vaultGroup(`e2e-vg-${r.group}`, r.group, 1, r.group))];
    return json({ vault_groups, total: vault_groups.length, page: 1, size: vault_groups.length });
  }
  const vault = (id: string, group: { id: string; name: string }) => ({ id, vault_group: group, vault_groups: [group] });
  const vaults = [vault(FORDEFI.evm.vaultId, ref("e2e-vg-default", "Default")), vault(FORDEFI.stellar.vaultId, ref("e2e-vg-default", "Default")), ...roles.map((r) => vault(r.vaultId, ref(`e2e-vg-${r.group}`, r.group)))];
  return json({ vaults, total: vaults.length, page: 1, size: vaults.length });
}

/** Fordefi create (`POST`) and get (`GET /{id}`) transaction: bearer and request signature checked, idempotent by `x-idempotence-id`, scripted failures by amount; role-vault transactions wait `quorumMs` for approval. Users, user groups, vault groups and vaults; the e2e control routes. */
export async function fordefi(method: string, path: string, headers: IncomingHttpHeaders, body: string, move: (s: FordefiSend) => Promise<string> = moveOnChain, quorumMs = QUORUM_MS): Promise<Reply | undefined> {
  if (path.startsWith("/fordefi/e2e/")) return fordefiControl(method, path, body);
  if (!path.startsWith("/fordefi/api/v1/")) return undefined;
  const fail = (status: number, detail: string) => ({ ...json({ title: "Request failed", detail }), status });
  if (headers.authorization !== `Bearer ${FORDEFI.token}`) return fail(401, "invalid API user token");
  if (method === "GET" && (path === "/fordefi/api/v1/users" || path === "/fordefi/api/v1/user-groups")) return fordefiDirectory(path);
  if (method === "GET" && (path === "/fordefi/api/v1/vault-groups" || path === "/fordefi/api/v1/vaults")) return fordefiVaults(path);
  const get = /^\/fordefi\/api\/v1\/transactions\/([0-9a-f-]{36})$/.exec(path);
  if (method === "GET" && get) {
    const tx = fordefiTxs.get(get[1]);
    if (!tx) return fail(404, `transaction ${get[1]} not found`);
    tx.polls++;
    return json(fordefiView(tx));
  }
  if (method !== "POST" || path !== `/fordefi${TRANSACTIONS}`) return fail(404, "not found");
  if (!signedBy(body, headers["x-timestamp"], headers["x-signature"])) return fail(401, "invalid request signature");
  const idempotence = headers["x-idempotence-id"];
  if (typeof idempotence !== "string" || !idempotence) return fail(400, "x-idempotence-id is required");
  const seen = byIdempotence.get(idempotence);
  if (seen) return json(fordefiView(seen));
  const s = fordefiParse(body);
  if (typeof s === "string") return fail(400, s);
  if (s.amount === FORDEFI.failures.policyBlocked) return { ...json(fordefiFixture("synthetic-policy-blocked")), status: 400 };
  if (s.amount === FORDEFI.failures.serverError) return { status: 500, body: "Internal Server Error", type: "text/plain" };
  if (s.chain === "stellar" && s.quorum) {
    const tx: FordefiTx = { id: randomUUID(), type: "stellar_transaction", polls: 0, final: "completed", state: "waiting_for_approval" };
    fordefiTxs.set(tx.id, tx);
    byIdempotence.set(idempotence, tx);
    setTimeout(() => void approve(tx, () => move(s)), quorumMs);
    return json(fordefiView(tx));
  }
  const tx: FordefiTx = { id: randomUUID(), type: `${s.chain}_transaction`, polls: 0, final: s.amount === FORDEFI.failures.aborted ? "aborted" : "completed" };
  if (tx.final === "completed") {
    try {
      tx.hash = await move(s);
    } catch (e) {
      [tx.final, tx.error] = ["failed", e instanceof Error ? e.message : String(e)];
    }
  }
  fordefiTxs.set(tx.id, tx);
  byIdempotence.set(idempotence, tx);
  return json(fordefiView(tx));
}

export function route(method: string, path: string, ipfsDir: string) {
  const sumsubOne = /^\/sumsub\/resources\/applicants\/-;externalUserId=([^/]+)\/one$/.exec(path);
  if (path === "/health") return json({ ok: true });
  if (method === "POST" && path === "/sumsub/resources/applicants") return json({ id: randomUUID(), createdAt: new Date().toISOString() });
  if (method === "GET" && sumsubOne) return json({ id: `applicant-${sumsubOne[1]}`, info: { firstName: "E2E", lastName: "Tester" } });
  if (method === "POST" && path === "/sumsub/resources/accessTokens/sdk") return json({ token: `e2e-token-${randomUUID()}` });
  if (path.startsWith("/metalprice/")) return json({ success: true, base: "USD", rates: { XAU: 0.0004, XAG: 0.03, USDXAU: 2500, USDXAG: 30 } });
  if (path.startsWith("/ipfs/")) {
    const file = join(ipfsDir, path.slice("/ipfs/".length).replace(/[^A-Za-z0-9._-]/g, "_"));
    if (existsSync(file)) return { status: 200, body: readFileSync(file, "utf8"), type: "application/json" };
  }
  return { status: 404, body: "not faked", type: "text/plain" };
}

/** An `/ipfs/<cid>` not on disk is read from the object store prefix (MinIO `ipfs/`, anonymous download). */
async function fromStore(store: string, path: string) {
  const r = await fetch(`${store}/${path.slice("/ipfs/".length).replace(/[^A-Za-z0-9._-]/g, "_")}`).catch(() => undefined);
  if (!r?.ok) return undefined;
  return { status: 200, body: Buffer.from(await r.arrayBuffer()), type: r.headers.get("content-type") ?? "application/octet-stream" };
}

export function serve(port: number, ipfsDir: string, ipfsStore?: string): Server {
  return createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c)).on("end", async () => {
      const { pathname: path, searchParams } = new URL(req.url ?? "/", "http://x");
      const method = req.method ?? "GET";
      const key = typeof req.headers["x-api-key"] === "string" ? req.headers["x-api-key"] : undefined;
      const body = Buffer.concat(chunks).toString();
      let r: Reply =
        intercepta(method, path, key, searchParams) ??
        (await interceptaKyt(method, path, key, searchParams, body)) ??
        (await fordefi(method, path, req.headers, body)) ??
        route(method, path, ipfsDir);
      if (r.status === 404 && ipfsStore && path.startsWith("/ipfs/")) r = (await fromStore(ipfsStore, path)) ?? r;
      if (r.delayMs) await sleep(r.delayMs);
      console.log(`${req.method} ${req.url} -> ${r.status}`);
      res.writeHead(r.status, { "content-type": r.type }).end(r.body);
    });
  }).listen(port, "127.0.0.1");
}

export async function postSumsubWebhook(apiUrl: string, secret: string, payload: object): Promise<Response> {
  const body = JSON.stringify(payload);
  const digest = createHmac("sha256", secret).update(body).digest("hex");
  return fetch(`${apiUrl}/v1/kyc/callback`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-payload-digest": digest, "x-payload-digest-alg": "HMAC_SHA256_HEX" },
    body,
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) serve(Number(process.argv[2]), process.argv[3], process.argv[4]);
