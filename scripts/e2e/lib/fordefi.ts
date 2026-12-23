// The e2e-only Fordefi identity shared by the stack env and the stand-in in fakes.ts, derived from fixed seeds; see docs/e2e.md "Fakes".

import { createECDH, createHash, createPrivateKey, createPublicKey } from "node:crypto";
import { Keypair } from "@stellar/stellar-sdk";
import { privateKeyToAccount } from "viem/accounts";

const seed = (name: string) => createHash("sha256").update(`pipeline-e2e-fordefi-${name}`).digest();

const ecdh = createECDH("prime256v1");
ecdh.setPrivateKey(seed("api-signer"));
const point = ecdh.getPublicKey();
const b64u = (b: Buffer) => b.toString("base64url");
const signingKey = createPrivateKey({
  key: { kty: "EC", crv: "P-256", d: b64u(ecdh.getPrivateKey()), x: b64u(point.subarray(1, 33)), y: b64u(point.subarray(33)) },
  format: "jwk",
});

export const FORDEFI = {
  token: "e2e-fordefi-api-user-token",
  signingKey,
  signingPem: signingKey.export({ type: "pkcs8", format: "pem" }).toString().trim(),
  publicKey: createPublicKey(signingKey),
  evm: { vaultId: "e2e00000-0000-4000-8000-000000031337", chain: "evm_e2e_anvil", vault: privateKeyToAccount(`0x${seed("evm-vault").toString("hex")}`).address },
  stellar: { vaultId: "e2e00000-0000-4000-8000-000099000001", chain: "stellar_e2e_standalone", vault: Keypair.fromRawEd25519Seed(seed("stellar-vault")) },
  evmFlaggedWallet: privateKeyToAccount(`0x${seed("evm-flagged").toString("hex")}`).address,
  stellarFlaggedWallet: Keypair.fromRawEd25519Seed(seed("stellar-flagged")),
  /** The ramp account of the backend's custody/ramp lists: an address only, no journey funds it. */
  evmRampWallet: privateKeyToAccount(`0x${seed("evm-ramp").toString("hex")}`).address,
  stellarRampWallet: Keypair.fromRawEd25519Seed(seed("stellar-ramp")),
  /** Scripted failures by the transfer amount in base units, on either chain. */
  failures: { policyBlocked: 1_001_000_000n, serverError: 1_002_000_000n, aborted: 1_003_000_000n },
  /** The trustee role: a vault in a vault group permitted to the user group `pipeline-trustee` (FORDEFI_ROLES `trustee`). */
  trustee: roleVault("trustee", "pipeline-trustee", "1"),
  /** The Risk Council role, the same way (FORDEFI_ROLES `risk_council`): the only one that may review a loan submission. */
  riskCouncil: roleVault("risk_council", "pipeline-risk-council", "2"),
  cashReporter: roleVault("cash_reporter", "pipeline-cash-reporter", "4"),
  securityAgent: roleVault("security_agent", "pipeline-security-agent", "5"),
  inspectionOperator: roleVault("inspection_operator", "pipeline-inspection-operator", "6"),
  /** The originator role has no vault, only the user group (FORDEFI_ROLES `originator`): it signs nothing on chain. */
  originator: { role: "originator", group: "pipeline-originator", groupId: "e2e00000-0000-4000-8000-0000000000a3" },
} as const;

export const ROLE_VAULTS = [FORDEFI.trustee, FORDEFI.riskCouncil, FORDEFI.cashReporter, FORDEFI.securityAgent, FORDEFI.inspectionOperator];

function roleVault(role: string, group: string, n: string) {
  return {
    role,
    group,
    groupId: `e2e00000-0000-4000-8000-0000000000a${n}`,
    vaultGroupId: `e2e00000-0000-4000-8000-0000000000b${n}`,
    vaultId: `e2e00000-0000-4000-8000-0000000000c${n}`,
    vault: Keypair.fromRawEd25519Seed(seed(role === "trustee" ? "stellar-trustee-vault" : `stellar-${role}-vault`)),
  };
}
