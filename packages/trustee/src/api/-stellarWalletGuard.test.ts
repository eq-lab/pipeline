// spec: GitHub issue #2845 — trustee has no path to the raw Stellar wallet signTransaction; every call site goes through the recording wrapper.
// The ESLint rule in eslint.config.js says the same, but trustee ESLint runs in
// neither the pre-commit gate nor CI; this test runs with the trustee suite.
import { describe, expect, it } from "vitest";

const sources = import.meta.glob<string>("/src/**/*.{ts,tsx}", {
  query: "?raw",
  import: "default",
  eager: true,
});

const WRAPPER = "/src/api/stellarWallet.ts";
const isTest = (path: string) => /\.test\.tsx?$/.test(path);

const STATIC_FROM_ROOT =
  /\b(import|export)\s+(type\s+)?([^;]*?)\s+from\s+["']@pipeline\/wallet-connect["']/gs;
const DYNAMIC_ROOT = /\bimport\(\s*["']@pipeline\/wallet-connect["']\s*\)/;

/** Ways a file could reach the raw hook: a named or namespace import, a re-export, a dynamic import. */
function rawWalletAccess(source: string): string[] {
  const hits: string[] = [];
  for (const m of source.matchAll(STATIC_FROM_ROOT)) {
    const [statement, , typeOnly, clause = ""] = m;
    if (typeOnly) continue;
    if (/\buseStellarWallet\b/.test(clause) || clause.includes("*")) {
      hits.push(statement.replace(/\s+/g, " "));
    }
  }
  if (DYNAMIC_ROOT.test(source))
    hits.push('import("@pipeline/wallet-connect")');
  return hits;
}

describe("trustee Stellar signing guard", () => {
  it("scans trustee sources, including the wrapper itself", () => {
    expect(Object.keys(sources).length).toBeGreaterThan(50);
    expect(sources[WRAPPER]).toBeDefined();
    // The wrapper is the one sanctioned raw import; the scanner must see it.
    expect(rawWalletAccess(sources[WRAPPER] ?? "")).toHaveLength(1);
  });

  it("flags every shape of raw access", () => {
    for (const snippet of [
      'import { useStellarWallet } from "@pipeline/wallet-connect";',
      'import {\n  ENV_X,\n  useStellarWallet as w,\n} from "@pipeline/wallet-connect";',
      'import * as wc from "@pipeline/wallet-connect";',
      'export { useStellarWallet } from "@pipeline/wallet-connect";',
      'const m = await import("@pipeline/wallet-connect");',
    ]) {
      expect(rawWalletAccess(snippet), snippet).not.toHaveLength(0);
    }
    expect(
      rawWalletAccess(
        'import { submitSigned, type StellarWalletState } from "@pipeline/wallet-connect";',
      ),
    ).toHaveLength(0);
  });

  it("no trustee source outside the wrapper reaches the raw wallet hook", () => {
    const offenders = Object.entries(sources)
      .filter(([path]) => path !== WRAPPER && !isTest(path))
      .flatMap(([path, source]) =>
        rawWalletAccess(source).map((hit) => `${path}: ${hit}`),
      );
    expect(offenders).toEqual([]);
  });
});
