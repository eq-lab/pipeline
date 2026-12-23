// spec: docs/product-specs/staking.md#default-pockets
export interface PocketAmounts {
  held: bigint;
  reserved: bigint;
  releasedTotal: bigint;
  claimedTotal: bigint;
}

export function pocketBalance({
  held,
  reserved,
  releasedTotal,
  claimedTotal,
}: PocketAmounts): bigint {
  const unclaimed = releasedTotal - claimedTotal;
  return held + reserved + (unclaimed > 0n ? unclaimed : 0n);
}
