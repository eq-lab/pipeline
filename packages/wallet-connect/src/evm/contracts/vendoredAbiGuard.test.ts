// @vitest-environment node
// Guard for #2851: every EVM function and event the trustee binds through wallet-connect must exist
// in the vendored pipeline-contracts sources (packages/shared/vendor/pipeline-contracts, commit in
// COMMIT). The worker has the same guard in packages/worker/tests/vendored_abi_guard.rs.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import {
  keccak256,
  stringToHex,
  toEventSignature,
  toFunctionSignature,
  type AbiEvent,
  type AbiFunction,
} from "viem";
import { describe, expect, it } from "vitest";
import * as dealTokenFactory from "./dealTokenFactory";
import * as loanRegistry from "./loanRegistry";
import * as minter from "./minter";
import * as riskCouncil from "./riskCouncil";
import * as securityRegistry from "./securityRegistry";

const VENDOR = fileURLToPath(
  new URL("../../../../shared/vendor/pipeline-contracts/src", import.meta.url),
);

/** Signatures that are not declared in pipeline-contracts/src (OpenZeppelin or token standards). */
const EXTERNAL_STANDARD = new Set(["paused()", "extsload(bytes32)"]);

/**
 * Hoodi-era bindings still carried and absent from 0bbec7b. Removing them is open work on #2851;
 * the guard fails on any other missing signature, and when one of these is no longer bound.
 */
const PENDING_REMOVAL = new Set([
  // securityRegistry.ts evmSecurityRegistryTerms12Abi: the Hoodi f92d719 12-field setTerms.
  "setTerms(uint256,(uint32,uint32,uint64,uint64,uint8,uint64,uint32,uint64,uint64,uint32,uint32,uint64))",
  // minter.ts minterRepaymentViewAbi: optional view, readEvmMinterRepayment falls back to extsload.
  "repayment(uint256,uint256)",
]);

function solFiles(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) solFiles(path, out);
    else if (name.endsWith(".sol")) out.push(path);
  }
  return out;
}

function stripComments(src: string): string {
  return src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/[^\n]*/g, "");
}

interface Decls {
  structs: Map<string, string[]>;
  enums: Set<string>;
  items: [string, string][];
}

function parseDecls(src: string, decls: Decls): void {
  for (const m of src.matchAll(/\bstruct\s+(\w+)\s*\{([^}]*)\}/g)) {
    decls.structs.set(
      m[1] ?? "",
      (m[2] ?? "")
        .split(";")
        .map((f) => f.trim())
        .filter(Boolean)
        .map((f) => f.split(/\s+/)[0] ?? ""),
    );
  }
  for (const m of src.matchAll(/\benum\s+(\w+)/g)) decls.enums.add(m[1] ?? "");
  for (const m of src.matchAll(/\b(?:event|function)\s+(\w+)\s*\(([^)]*)\)/g)) {
    decls.items.push([m[1] ?? "", m[2] ?? ""]);
  }
}

function canonicalType(raw: string, decls: Decls): string {
  const i = raw.indexOf("[");
  const suffix = i >= 0 ? raw.slice(i) : "";
  const base = (i >= 0 ? raw.slice(0, i) : raw).split(".").pop() ?? raw;
  let out: string;
  if (base === "uint") out = "uint256";
  else if (base === "int") out = "int256";
  else if (decls.structs.has(base))
    out = `(${decls.structs
      .get(base)!
      .map((f) => canonicalType(f, decls))
      .join(",")})`;
  else if (decls.enums.has(base)) out = "uint8";
  else if (/^[A-Z]/.test(base)) out = "address";
  else out = base;
  return out + suffix;
}

function vendoredSignatures(): Set<string> {
  const decls: Decls = { structs: new Map(), enums: new Set(), items: [] };
  const paths = solFiles(VENDOR);
  expect(paths.length).toBeGreaterThan(0);
  for (const path of paths) {
    parseDecls(stripComments(readFileSync(path, "utf8")), decls);
  }
  return new Set(
    decls.items.map(([name, params]) => {
      const types = params
        .split(",")
        .map((p) => p.trim())
        .filter(Boolean)
        .map((p) => canonicalType(p.split(/\s+/)[0] ?? "", decls));
      return `${name}(${types.join(",")})`;
    }),
  );
}

const MODULES = {
  dealTokenFactory,
  loanRegistry,
  minter,
  riskCouncil,
  securityRegistry,
};

/** Every function and event in the exported ABIs of the EVM contract modules, by signature. */
function boundSignatures(): Map<string, string> {
  const out = new Map<string, string>();
  for (const [module, exports] of Object.entries(MODULES)) {
    for (const [name, value] of Object.entries(exports)) {
      if (!Array.isArray(value)) continue;
      for (const item of value as unknown[]) {
        if (typeof item !== "object" || item === null) continue;
        const type = (item as { type?: unknown }).type;
        if (type === "function") {
          out.set(
            toFunctionSignature(item as AbiFunction),
            `${module}.${name}`,
          );
        } else if (type === "event") {
          out.set(toEventSignature(item as AbiEvent), `${module}.${name}`);
        }
      }
    }
  }
  return out;
}

describe("wallet-connect EVM ABIs against pipeline-contracts@0bbec7b", () => {
  it("parses known 0bbec7b signatures from the vendored sources", () => {
    const vendored = vendoredSignatures();
    for (const sig of [
      "resolveFlag(uint256,uint256,uint8,bytes32)",
      "amendEconomics(uint256,uint32,uint64)",
      "CashRepaid(uint256,uint256,uint256,uint256,uint256,uint64,bytes32)",
      "PaymentUnrecorded(uint256,uint256,uint256,uint256)",
    ]) {
      expect(vendored, sig).toContain(sig);
    }
    expect(vendored).not.toContain("approveInspection(uint256)");
  });

  it("binds only functions and events declared in the vendored sources", () => {
    const vendored = vendoredSignatures();
    const bound = boundSignatures();
    expect(bound.size).toBeGreaterThan(10);

    const missing = [...bound]
      .filter(
        ([sig]) =>
          !vendored.has(sig) &&
          !EXTERNAL_STANDARD.has(sig) &&
          !PENDING_REMOVAL.has(sig),
      )
      .map(([sig, where]) => `${sig} (${where})`);
    expect(missing).toEqual([]);

    const stale = [...PENDING_REMOVAL].filter((sig) => !bound.has(sig));
    expect(stale).toEqual([]);
  });

  it("filters repayment recovery logs only on topics of vendored events", () => {
    const topics = new Set(
      [...vendoredSignatures()].map((sig) => keccak256(stringToHex(sig))),
    );
    for (const topic of minter.EVM_RECOVERY_EVENT_TOPICS) {
      expect(topics, topic).toContain(topic);
    }
  });
});
