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
  /** Scripted failures by the transfer amount in base units, on either chain. */
  failures: { policyBlocked: 1_001_000_000n, serverError: 1_002_000_000n, aborted: 1_003_000_000n },
  /** Trustee-action role vaults on the Stellar chain, each with the user group FORDEFI_ROLES names. */
  roles: { trustee: roleVault("trustee", 1), cash_reporter: roleVault("cash_reporter", 2), risk_council: roleVault("risk_council", 3), security_agent: roleVault("security_agent", 4) },
  /** How long a role-vault transaction waits for its group's quorum before the stand-in submits it; E2E_FORDEFI_QUORUM_MS overrides. */
  quorumMs: 10_000,
} as const;

function roleVault(role: string, n: number) {
  return { vaultId: `e2e00000-0000-4000-8000-${String(n).padStart(12, "0")}`, group: `pipeline-${role.replace("_", "-")}`, vault: Keypair.fromRawEd25519Seed(seed(`stellar-${role}-vault`)) };
}
