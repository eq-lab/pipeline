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
  /** The trustee role: a vault in a vault group permitted to the user group `pipeline-trustee` (FORDEFI_ROLES `trustee`). */
  trustee: {
    group: "pipeline-trustee",
    groupId: "e2e00000-0000-4000-8000-0000000000a1",
    vaultGroupId: "e2e00000-0000-4000-8000-0000000000b1",
    vaultId: "e2e00000-0000-4000-8000-0000000000c1",
    vault: Keypair.fromRawEd25519Seed(seed("stellar-trustee-vault")),
  },
} as const;
