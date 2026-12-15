/** Inclusion fee of Stellar write txs from getFeeStats (#2783). spec: docs/frontend/wallet-flows.md */
import { BASE_FEE, type rpc as SorobanRpc } from "@stellar/stellar-sdk";

const DEFAULTS = {
  min: 100_000,
  margin: 1.5,
  cap: 100_000,
  fallback: 100_000,
};
let config = { ...DEFAULTS };

const positive = (raw: unknown, dflt: number): number => {
  const n = Number(raw);
  return raw !== "" && raw != null && Number.isFinite(n) && n > 0 ? n : dflt;
};

export function setStellarInclusionFeeConfig(raw: {
  min?: unknown;
  margin?: unknown;
  cap?: unknown;
  fallback?: unknown;
}): void {
  config = {
    min: positive(raw.min, DEFAULTS.min),
    margin: positive(raw.margin, DEFAULTS.margin),
    cap: positive(raw.cap, DEFAULTS.cap),
    fallback: positive(raw.fallback, DEFAULTS.fallback),
  };
}

/**
 * Stroops as a string for `TransactionBuilder({ fee })`:
 * min(cap, max(MIN_INCLUSION_FEE, p90 × margin)), never below BASE_FEE.
 */
export async function chooseInclusionFee(
  server: Pick<SorobanRpc.Server, "getFeeStats">,
  kind: "soroban" | "classic" = "soroban",
): Promise<string> {
  let fee = config.fallback;
  try {
    const stats = await server.getFeeStats();
    const p90 = Number(
      (kind === "soroban" ? stats.sorobanInclusionFee : stats.inclusionFee).p90,
    );
    if (Number.isFinite(p90)) {
      fee = Math.max(config.min, p90 * config.margin);
    }
  } catch {
    // fall back to the configured default
  }
  return String(
    Math.ceil(Math.max(Number(BASE_FEE), Math.min(fee, config.cap))),
  );
}
