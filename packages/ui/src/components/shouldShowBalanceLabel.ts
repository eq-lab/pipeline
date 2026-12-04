/**
 * Balance subtitle visibility rule shared by `TokenInput` and `TokenAmountDisplay`:
 * hidden when empty, "—" or a zero amount ("0", "0.00", "0,000.0").
 * spec: docs/frontend/ui-components.md#tokenamountdisplay
 */
export function shouldShowBalanceLabel(balanceLabel?: string): boolean {
  return (
    !!balanceLabel &&
    balanceLabel !== "—" &&
    !/^0(\.0+)?$/.test(balanceLabel.replace(/,/g, ""))
  );
}
