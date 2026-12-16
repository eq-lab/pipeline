// spec: docs/frontend/trustee-flows.md#risk-council-actions
async function digestHex(bytes: BufferSource): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest), (b) =>
    b.toString(16).padStart(2, "0"),
  ).join("");
}

export function sha256Hex(preimage: string): Promise<string> {
  return digestHex(new TextEncoder().encode(preimage));
}

export async function sha256FileHex(file: Blob): Promise<string> {
  return digestHex(await file.arrayBuffer());
}
