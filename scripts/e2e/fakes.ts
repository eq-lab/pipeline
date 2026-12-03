// Local stand-ins for Sumsub, Intercepta AML and KYT (EVM and Stellar), MetalpriceAPI and the IPFS gateway, plus the signed Sumsub webhook helper; see docs/e2e.md "Fakes".

import { createHash, createHmac, randomUUID } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import { Keypair } from "@stellar/stellar-sdk";
import { PORTS } from "./lib/env";
import { EVM_CHAIN_ID } from "./lib/guard";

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
  kytClear: "0x75bbded46be059da7a3985f1d560c5629abefdf3",
  kytNotFound: synthetic("404"),
  kytServerError: synthetic("503"),
} as const;

const RECORDED: Record<string, [quick: string, deep: string]> = {
  [INTERCEPTA.lazarus]: ["lazarus-quick", "lazarus-deep"],
  [INTERCEPTA.garantex]: ["garantex-f437-deep", "garantex-f437-deep"],
  [INTERCEPTA.clean]: ["probe-vitalik-quick", "vitalik-deep"],
  [STELLAR_INTERCEPTA.flagged]: ["stellar-quick-scam", "stellar-quick-scam"],
  [STELLAR_INTERCEPTA.linkedFlagged]: ["stellar-quick-scam", "stellar-quick-scam"],
  [STELLAR_INTERCEPTA.clear]: ["synthetic-stellar-clear", "synthetic-stellar-clear"],
  [STELLAR_INTERCEPTA.linkedClear]: ["synthetic-stellar-clear", "synthetic-stellar-clear"],
  [STELLAR_INTERCEPTA.kytFlagged]: ["synthetic-stellar-clear", "synthetic-stellar-clear"],
  [STELLAR_INTERCEPTA.kytServerError]: ["synthetic-stellar-clear", "synthetic-stellar-clear"],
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
  return fixture(sender === INTERCEPTA.kytFlagged ? "guide-evm-kyt-high" : "guide-evm-kyt-low");
}

/** Address scans: EVM `account/{a}/quick-scan|toxic-score`, Stellar `stellar/account/{G|M|C…}/quick-scan|deep-scan`, neither with a query. */
export function intercepta(method: string, path: string, apiKey: string | undefined, query = new URLSearchParams()): Reply | undefined {
  const evm = /^\/intercepta\/v2\/extension\/account\/([^/]+)\/(quick-scan|toxic-score)$/.exec(path);
  const stellar = /^\/intercepta\/v2\/extension\/stellar\/account\/([^/]+)\/(quick-scan|deep-scan)$/.exec(path);
  const m = evm ?? stellar;
  if (method !== "GET" || !m) return undefined;
  if (!apiKey) return fixture("nokey-403", 403);
  const address = stellar ? m[1] : m[1].toLowerCase();
  if (stellar ? !/^([GC][A-Z2-7]{55}|M[A-Z2-7]{68})$/.test(address) || query.size > 0 : !/^0x[0-9a-f]{40}$/.test(address) || query.size > 0)
    return fixture(stellar ? "synthetic-stellar-400" : "invalid-quick", 400);
  if (address === INTERCEPTA.serverError) return { status: 502, body: "Bad Gateway", type: "text/plain" };
  if (address === STELLAR_INTERCEPTA.serverError) return fixture("synthetic-stellar-503", 503);
  if (address === INTERCEPTA.timeout || address === STELLAR_INTERCEPTA.timeout) return { ...fixture("fresh-quick"), delayMs: 10_000 };
  const firstCall = address === INTERCEPTA.rateLimitedOnce && !limitedOnce.has(address);
  if (firstCall) limitedOnce.add(address);
  if (address === INTERCEPTA.rateLimited || firstCall) return fixture("addr-2659-deep", 429);
  const [quick, deep] = RECORDED[address] ?? ["fresh-quick", "fresh-quick"];
  return fixture(m[2] === "quick-scan" ? quick : deep);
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
      let r: Reply =
        intercepta(method, path, key, searchParams) ?? (await interceptaKyt(method, path, key, searchParams, Buffer.concat(chunks).toString())) ?? route(method, path, ipfsDir);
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
