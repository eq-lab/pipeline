/**
 * Chain-agnostic stake/unstake flow adapter — exposes a unified `StakeFlowState`
 * so the stake/unstake route consumes one shape instead of chain-specific hooks.
 * Mirrors `useDepositFlow`.
 *
 * spec: docs/frontend/wallet-flows.md#stake--unstake-adapter-usestakeflow
 * (architecture, convert-scale design choices, per-(chain,tab) steps, trustline model).
 */

import { useCallback } from "react";
import {
  useWalletView,
  // EVM
  useEvmWallet,
  useEvmNetworkGuard,
  useEvmToken,
  useStakedPlusdAsset,
  useStake,
  useUnstake,
  useStakedPlusdConvertToShares,
  useStakedPlusdConvertToAssets,
  useNetworkFeeEstimate,
  // Stellar
  useStellarWallet,
  useStellarSacToken,
  useStellarToken,
  useStellarXlmBalance,
  useStellarDepositManagerAddresses,
  useStellarStake,
  useStellarUnstake,
  useStellarStakeConvertToShares,
  useStellarUnstakeConvertToAssets,
  useStellarStakedPlusdBalance,
  useStellarChangeTrustStakedPlusd,
  useChangeTrust,
  SAC_DECIMALS,
  sacDisplayToRaw,
  useStellarNetworkFeeEstimate,
  parseUnits,
} from "@/wallet";
import type { WrongNetworkInfo } from "@/wallet";
import { useActionConfirmedRefresh } from "@/api";
import { ENV } from "@/lib/env";
import { useSuccessEdge } from "./useSuccessEdge";
import { formatUsdc, formatUsdcInput } from "@/lib/usdc";
import { formatUnits4 } from "@/utils/formatUnits4";
import { toUserError, type UserFacingError } from "@/utils/userError";

// ── Types ─────────────────────────────────────────────────────────────────────

export type StakeTab = "stake" | "unstake";

/**
 * `"error"` mirrors #1024's deposit-flow derivation (mutation `error` set
 * and not pending; success wins over error). spec:
 * docs/frontend/wallet-flows.md#step-error-state
 */
export type StakeStepState = "idle" | "success" | "error";

export interface StakeStepInfo {
  label: string;
  actionLabel: string;
  state: StakeStepState;
  loading: boolean;
  disabled: boolean;
  onAction: () => void;
  /** Optional testid hint for the route to pass to the StepsCard. */
  testId?: string;
  /**
   * Set only when `state` is `"error"` — the mapped, human-safe message line
   * (never the raw error text). spec: docs/frontend/error-handling.md
   */
  errorMessage?: string;
  /** Raw error text for the details dialog — never rendered inline. */
  errorDetails?: string;
}

/** Per-step write transaction state — used by the component for toast emission. */
export interface StepTxState {
  isPending: boolean;
  isSuccess: boolean;
  error: Error | null;
  /** The mapped form of `error` (`toUserError`) — undefined while `error` is null. */
  userError?: UserFacingError;
}

/**
 * Unified state shape consumed by the stake/unstake route component.
 */
export interface StakeFlowState {
  // ── Connection ─────────────────────────────────────────────────────────
  isConnected: boolean;
  connect: () => void;
  address: string | undefined;

  // ── Token info ─────────────────────────────────────────────────────────
  /** Token decimals at the active chain's balance scale. */
  decimals: number | undefined;
  /**
   * Decimals for the convert hooks' output scale.
   * EVM: the live decimals of the output token (sPLUSD on Stake, PLUSD on
   * Unstake), undefined while loading; Stellar: 7 (SAC_DECIMALS).
   */
  convertDecimals: number | undefined;
  /** Formatted input balance string (no $ prefix). */
  formattedInputBalance: string | undefined;
  /** Formatted output balance string (no $ prefix). */
  formattedOutputBalance: string | undefined;
  /** Raw input balance bigint at active-chain decimals */
  balance: bigint | undefined;

  // ── Input derivations ──────────────────────────────────────────────────
  isReady: boolean;
  hasBalance: boolean;
  exceedsBalance: boolean;

  // ── Preview ────────────────────────────────────────────────────────────
  previewOutputValue: string;
  exchangeRateText: string;

  // ── Network fee ────────────────────────────────────────────────────────
  networkFee: string | undefined;

  // ── Input disabled ─────────────────────────────────────────────────────
  isInputDisabled: boolean;

  // ── Steps ──────────────────────────────────────────────────────────────
  /** Ordered list of steps to render in the StepsCard. */
  steps: StakeStepInfo[];

  // ── Per-step write-state (for toast emission) ─────────────────────────
  step1Tx: StepTxState;
  step2Tx: StepTxState;

  // ── Refetch helpers ───────────────────────────────────────────────────
  refetchBalances: () => void;

  // ── Quick-amount handler ───────────────────────────────────────────────
  onQuickAmount: (idx: number) => void;

  needsXlmFunding: boolean;

  wrongNetwork: WrongNetworkInfo | undefined;
}

// ── Constants ─────────────────────────────────────────────────────────────────

const ZERO_ADDRESS = "0x0000000000000000000000000000000000000000" as const;

// ── Format helpers ────────────────────────────────────────────────────────────

/**
 * Formats a Stellar SAC raw balance to a plain decimal string (no $ prefix).
 */
function formatStellarBalancePlain(raw: bigint, decimals: number): string {
  const n = Number(raw) / 10 ** decimals;
  return n.toLocaleString("en-US", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
}

// ── useStakeFlow ──────────────────────────────────────────────────────────────

/**
 * Returns the unified stake/unstake flow state for the active chain and tab.
 * All hooks are called unconditionally.
 *
 * @param tab          - Current tab ("stake" | "unstake").
 * @param amountBig    - Parsed amount from the text input (bigint at active decimals).
 * @param setAmountInput - Input setter (for quick-amount handlers).
 */
export function useStakeFlow(
  tab: StakeTab,
  amountBig: bigint,
  setAmountInput: (v: string) => void,
): StakeFlowState {
  const { kind } = useWalletView();
  const isStellar = kind === "stellar";
  const isStake = tab === "stake";

  // ── EVM: connection + token hooks (called unconditionally) ─────────────────
  const {
    address: evmAddress,
    isConnected: isEvmConnected,
    connect: evmConnect,
  } = useEvmWallet();
  const { wrongNetwork } = useEvmNetworkGuard();

  const { plusd: plusdFromVault } = useStakedPlusdAsset();
  const plusdAddr = (plusdFromVault ?? ZERO_ADDRESS) as `0x${string}`;
  const splusdAddr = ENV.STAKED_PLUSD_ADDRESS as `0x${string}`;

  // Stake-tab input: PLUSD → spender = sPLUSD vault (approval required).
  // Unstake-tab input: sPLUSD → no spender (caller owns shares, no approval).
  const evmPlusdToken = useEvmToken({ token: plusdAddr, spender: splusdAddr });
  const evmSplusdToken = useEvmToken({ token: splusdAddr });

  // Write surfaces — always mounted.
  const evmStake = useStake();
  const evmUnstake = useUnstake();

  // Network-fee estimates — called unconditionally.
  const { feeEth: stakeFeeEth } = useNetworkFeeEstimate("stake");
  const { feeEth: unstakeFeeEth } = useNetworkFeeEstimate("unstake");

  // Convert hooks — called unconditionally (disabled via undefined when on wrong tab).
  const evmSharesPreview = useStakedPlusdConvertToShares(
    isStake ? amountBig : undefined,
  );
  const evmAssetsPreview = useStakedPlusdConvertToAssets(
    !isStake ? amountBig : undefined,
  );
  const evmOneStake =
    isStake && evmPlusdToken.decimals !== undefined
      ? parseUnits("1", evmPlusdToken.decimals)
      : undefined;
  const evmOneUnstake =
    !isStake && evmSplusdToken.decimals !== undefined
      ? parseUnits("1", evmSplusdToken.decimals)
      : undefined;
  const evmRateSharesPerPlusd = useStakedPlusdConvertToShares(evmOneStake);
  const evmRateAssetsPerSplusd = useStakedPlusdConvertToAssets(evmOneUnstake);

  // ── Stellar: connection + token hooks (called unconditionally) ─────────────
  const {
    address: stellarAddress,
    isConnected: isStellarConnected,
    connect: stellarConnect,
  } = useStellarWallet();

  // Resolve PLUSD classic-asset issuer and SAC contract address from the
  // deposit-manager addresses (same source the deposit/withdraw flow uses).
  const { addresses: stellarAddresses } = useStellarDepositManagerAddresses();

  // PLUSD SAC balance — Stake tab input (uses useStellarSacToken for balance,
  // but we need the balance as a raw bigint via sacDisplayToRaw).
  // Mirror the deposit flow: pass the resolved issuer so Horizon matching works
  // on the real (non-mock) path. An empty issuer only matches on the mock path
  // and causes balance to read as 0 in production.
  const stellarPlusdSac = useStellarSacToken({
    assetCode: "PLUSD",
    assetIssuer: stellarAddresses?.plusdAsset.issuer ?? "",
    contractId: stellarAddresses?.plusd ?? "",
  });
  // Also get PLUSD balance via useStellarToken for consistency with TopBar.
  const stellarUsdcToken = useStellarToken();
  const xlm = useStellarXlmBalance();

  // sPLUSD share balance — Unstake tab input (raw bigint from the vault).
  const stellarSplusdBalance = useStellarStakedPlusdBalance();

  // Write surfaces — always mounted.
  const stellarStake = useStellarStake();
  const stellarUnstake = useStellarUnstake();

  const confirmAction = useActionConfirmedRefresh();
  useSuccessEdge(evmStake.isSuccess, () => confirmAction({ type: "Stake" }));
  useSuccessEdge(evmUnstake.isSuccess, () =>
    confirmAction({ type: "Unstake" }),
  );
  useSuccessEdge(stellarStake.isSuccess, () =>
    confirmAction({ type: "Stake" }),
  );
  useSuccessEdge(stellarUnstake.isSuccess, () =>
    confirmAction({ type: "Unstake" }),
  );

  // Trustline hooks — always mounted.
  // Stake: only classic-asset share deployments need an sPLUSD trustline.
  const splusdTrustline = useStellarChangeTrustStakedPlusd();
  // Unstake: needs PLUSD trustline (same as deposit flow).
  const plusdTrustline = useChangeTrust();

  // Stellar convert hooks — called unconditionally.
  // Stake: PLUSD → sPLUSD
  const stellarSharesPreview = useStellarStakeConvertToShares(
    isStake ? amountBig : undefined,
  );
  const stellarAssetsPreview = useStellarUnstakeConvertToAssets(
    !isStake ? amountBig : undefined,
  );
  const stellarOneStake = isStake ? parseUnits("1", SAC_DECIMALS) : undefined;
  const stellarOneUnstake = !isStake
    ? parseUnits("1", SAC_DECIMALS)
    : undefined;
  const stellarRateSharesPerPlusd =
    useStellarStakeConvertToShares(stellarOneStake);
  const stellarRateAssetsPerSplusd =
    useStellarUnstakeConvertToAssets(stellarOneUnstake);

  // ── EVM derived state ──────────────────────────────────────────────────────

  const evmInputToken = isStake ? evmPlusdToken : evmSplusdToken;
  const evmOutputToken = isStake ? evmSplusdToken : evmPlusdToken;
  const evmConvertDecimals = evmOutputToken.decimals;

  const evmDecimals = evmInputToken.decimals;
  const evmBalance = evmInputToken.balance as bigint | undefined;
  const evmFormattedInputBalance = evmInputToken.formattedBalance;
  const evmFormattedOutputBalance = evmOutputToken.formattedBalance;

  const evmIsReady = evmDecimals !== undefined && evmBalance !== undefined;
  const evmHasBalance =
    evmIsReady && amountBig > 0n && amountBig <= (evmBalance ?? 0n);

  const evmAllowance = isStake ? evmPlusdToken.allowance : undefined;
  const evmNeedsApproval =
    isStake &&
    evmAllowance !== undefined &&
    amountBig > 0n &&
    evmAllowance < amountBig;
  const evmHasSufficientAllowance =
    isStake &&
    evmAllowance !== undefined &&
    amountBig > 0n &&
    evmAllowance >= amountBig;

  const evmCanApprove =
    isStake &&
    isEvmConnected &&
    evmHasBalance &&
    evmNeedsApproval &&
    !evmPlusdToken.isApprovePending &&
    !evmStake.isSuccess;

  const evmCanStake =
    isStake &&
    isEvmConnected &&
    evmHasBalance &&
    evmHasSufficientAllowance &&
    !evmStake.isPending &&
    !evmStake.isSuccess;

  const evmCanUnstake =
    !isStake &&
    isEvmConnected &&
    evmHasBalance &&
    !evmUnstake.isPending &&
    !evmUnstake.isSuccess;

  // Mapped errors (#1034) — mirrors #1024's deposit-flow derivation: success
  // wins over error. spec: docs/frontend/error-handling.md
  const evmStep1Error = isStake ? evmPlusdToken.approveError : null;
  const evmStep1UserError = evmStep1Error
    ? toUserError(evmStep1Error)
    : undefined;
  const evmStep2Error = evmStake.error;
  const evmStep2UserError = evmStep2Error
    ? toUserError(evmStep2Error)
    : undefined;
  const evmUnstakeError = evmUnstake.error;
  const evmUnstakeUserError = evmUnstakeError
    ? toUserError(evmUnstakeError)
    : undefined;

  const evmStep1State: StakeStepState =
    isStake &&
    (evmHasSufficientAllowance || evmStake.isSuccess) &&
    isEvmConnected
      ? "success"
      : evmStep1Error && !evmPlusdToken.isApprovePending
        ? "error"
        : "idle";
  const evmStep2State: StakeStepState = evmStake.isSuccess
    ? "success"
    : evmStep2Error && !evmStake.isPending
      ? "error"
      : "idle";
  const evmUnstakeStepState: StakeStepState = evmUnstake.isSuccess
    ? "success"
    : evmUnstakeError && !evmUnstake.isPending
      ? "error"
      : "idle";

  // EVM preview and rate.
  const evmPreviewRaw = isStake ? evmSharesPreview.data : evmAssetsPreview.data;
  const evmPreviewOutputValue =
    evmPreviewRaw !== undefined && evmConvertDecimals !== undefined
      ? formatUsdc(evmPreviewRaw, evmConvertDecimals).replace(/,/g, "")
      : "0";

  const evmExchangeRateText = (() => {
    if (evmConvertDecimals === undefined) return "—";
    if (isStake) {
      if (evmRateSharesPerPlusd.data === undefined) return "—";
      return `1 PLUSD = ${formatUnits4(evmRateSharesPerPlusd.data, evmConvertDecimals)} sPLUSD`;
    }
    if (evmRateAssetsPerSplusd.data === undefined) return "—";
    return `1 sPLUSD = ${formatUnits4(evmRateAssetsPerSplusd.data, evmConvertDecimals)} PLUSD`;
  })();

  const evmNetworkFee = isStake ? stakeFeeEth : unstakeFeeEth;

  // ── Stellar derived state ──────────────────────────────────────────────────

  // PLUSD balance (Stake tab input): convert Horizon decimal string to bigint.
  // Use the same approach as the deposit flow (sacDisplayToRaw).
  const stellarPlusdBalanceRaw: bigint | undefined =
    isStellarConnected && stellarPlusdSac.balance !== undefined
      ? (() => {
          try {
            return sacDisplayToRaw(stellarPlusdSac.balance);
          } catch {
            return undefined;
          }
        })()
      : undefined;

  // sPLUSD share balance (Unstake tab input): already a raw bigint from the vault.
  const stellarSplusdBalanceRaw: bigint | undefined =
    stellarSplusdBalance.balance;

  // Stellar fee estimates — called unconditionally; simulated at
  // min(1000, balance): a larger amount fails the transfer (#2470).
  const { feeXlm: stellarStakeFeeXlm } = useStellarNetworkFeeEstimate(
    "stake",
    stellarPlusdBalanceRaw,
  );
  const { feeXlm: stellarUnstakeFeeXlm } = useStellarNetworkFeeEstimate(
    "unstake",
    stellarSplusdBalanceRaw,
  );

  const stellarInputBalance = isStake
    ? stellarPlusdBalanceRaw
    : stellarSplusdBalanceRaw;
  const stellarOutputBalance = isStake
    ? stellarSplusdBalanceRaw
    : stellarPlusdBalanceRaw;

  const stellarFormattedInputBalance =
    stellarInputBalance !== undefined
      ? formatStellarBalancePlain(stellarInputBalance, SAC_DECIMALS)
      : undefined;

  const stellarFormattedOutputBalance =
    stellarOutputBalance !== undefined
      ? formatStellarBalancePlain(stellarOutputBalance, SAC_DECIMALS)
      : undefined;

  const stellarIsReady =
    isStellarConnected && stellarInputBalance !== undefined;
  const stellarHasBalance =
    stellarIsReady &&
    amountBig > 0n &&
    amountBig <= (stellarInputBalance ?? 0n);

  // Trustline states — sPLUSD uses the fail-safe `trustlineStatus` discriminator.
  // spec: docs/frontend/wallet-flows.md#trustline-model.
  const stellarSplusdTrustlineStatus = splusdTrustline.trustlineStatus;
  const stellarSplusdTrustlineSatisfied =
    stellarSplusdTrustlineStatus === "satisfied" ||
    stellarSplusdTrustlineStatus === "not_required";
  const stellarSplusdNeedsTrustline = splusdTrustline.needsTrustline;
  const stellarPlusdNeedsTrustline = plusdTrustline.needsTrustline;

  // Step gates.
  // Step 1 (trustline) — gated on being connected and amount > 0.
  const canStellarEnableSplusd =
    isStake &&
    isStellarConnected &&
    stellarHasBalance &&
    stellarSplusdNeedsTrustline &&
    !splusdTrustline.isPending;

  const canStellarEnablePlusd =
    !isStake &&
    isStellarConnected &&
    stellarHasBalance &&
    stellarPlusdNeedsTrustline &&
    !plusdTrustline.isPending;

  // Step 2 (stake/unstake) — gated on trustline being satisfied/not-required;
  // loading/error/needed all block. spec: docs/frontend/wallet-flows.md#trustline-model.
  const canStellarStake =
    isStake &&
    isStellarConnected &&
    stellarHasBalance &&
    stellarSplusdTrustlineSatisfied &&
    !stellarStake.isPending &&
    !stellarStake.isSuccess;

  const canStellarUnstake =
    !isStake &&
    isStellarConnected &&
    stellarHasBalance &&
    !stellarPlusdNeedsTrustline &&
    !stellarUnstake.isPending &&
    !stellarUnstake.isSuccess;

  // Mapped errors (#1034) — mirrors the EVM path's derivation above.
  // spec: docs/frontend/error-handling.md
  const stellarSplusdTrustlineError = splusdTrustline.error;
  const stellarSplusdTrustlineUserError = stellarSplusdTrustlineError
    ? toUserError(stellarSplusdTrustlineError)
    : undefined;
  const stellarPlusdTrustlineError = plusdTrustline.error;
  const stellarPlusdTrustlineUserError = stellarPlusdTrustlineError
    ? toUserError(stellarPlusdTrustlineError)
    : undefined;
  const stellarStakeError = stellarStake.error;
  const stellarStakeUserError = stellarStakeError
    ? toUserError(stellarStakeError)
    : undefined;
  const stellarUnstakeError = stellarUnstake.error;
  const stellarUnstakeUserError = stellarUnstakeError
    ? toUserError(stellarUnstakeError)
    : undefined;

  // Step states — sPLUSD trustline step is "success" only when satisfied/not-required.
  // spec: docs/frontend/wallet-flows.md#trustline-model.
  const stellarSplusdTrustlineState: StakeStepState =
    stellarSplusdTrustlineSatisfied && isStellarConnected
      ? "success"
      : stellarSplusdTrustlineError && !splusdTrustline.isPending
        ? "error"
        : "idle";
  const stellarPlusdTrustlineState: StakeStepState =
    !stellarPlusdNeedsTrustline && isStellarConnected
      ? "success"
      : stellarPlusdTrustlineError && !plusdTrustline.isPending
        ? "error"
        : "idle";
  const stellarStakeStepState: StakeStepState = stellarStake.isSuccess
    ? "success"
    : stellarStakeError && !stellarStake.isPending
      ? "error"
      : "idle";
  const stellarUnstakeStepState: StakeStepState = stellarUnstake.isSuccess
    ? "success"
    : stellarUnstakeError && !stellarUnstake.isPending
      ? "error"
      : "idle";

  // Stellar preview and rate.
  const stellarPreviewOutputValue = isStake
    ? stellarSharesPreview.data !== undefined
      ? formatUsdc(stellarSharesPreview.data, SAC_DECIMALS).replace(/,/g, "")
      : "0"
    : stellarAssetsPreview.data !== undefined
      ? formatUsdc(stellarAssetsPreview.data, SAC_DECIMALS).replace(/,/g, "")
      : "0";

  const stellarExchangeRateText = (() => {
    if (isStake) {
      if (stellarRateSharesPerPlusd.data === undefined) return "—";
      return `1 PLUSD = ${formatUnits4(stellarRateSharesPerPlusd.data, SAC_DECIMALS)} sPLUSD`;
    }
    if (stellarRateAssetsPerSplusd.data === undefined) return "—";
    return `1 sPLUSD = ${formatUnits4(stellarRateAssetsPerSplusd.data, SAC_DECIMALS)} PLUSD`;
  })();

  const stellarNetworkFee = isStake ? stellarStakeFeeXlm : stellarUnstakeFeeXlm;

  // ── Quick-amount handlers ──────────────────────────────────────────────────

  const onEvmQuickAmount = useCallback(
    (idx: number) => {
      const bal = evmBalance;
      const dec = evmDecimals;
      if (dec === undefined || bal === undefined) return;
      let next: bigint;
      if (idx === 0) next = (bal * 25n) / 100n;
      else if (idx === 1) next = bal / 2n;
      else if (idx === 2) next = (bal * 75n) / 100n;
      else if (idx === 3) next = bal;
      else return;
      setAmountInput(formatUsdcInput(next, dec));
    },
    [evmBalance, evmDecimals, setAmountInput],
  );

  const onStellarQuickAmount = useCallback(
    (idx: number) => {
      const bal = stellarInputBalance;
      if (bal === undefined) return;
      let next: bigint;
      if (idx === 0) next = (bal * 25n) / 100n;
      else if (idx === 1) next = bal / 2n;
      else if (idx === 2) next = (bal * 75n) / 100n;
      else if (idx === 3) next = bal;
      else return;
      setAmountInput(formatUsdcInput(next, SAC_DECIMALS));
    },
    [stellarInputBalance, setAmountInput],
  );

  // Suppress unused warning for stellarUsdcToken (called unconditionally per
  // Rules of Hooks — not used in the Stellar stake flow but must be mounted).
  void stellarUsdcToken;

  const stellarNeedsXlmFunding =
    isStellarConnected &&
    (xlm.accountExists === false ||
      (xlm.xlmBalance !== undefined && sacDisplayToRaw(xlm.xlmBalance) === 0n));

  // ── Select the active state by chain ──────────────────────────────────────

  if (!isStellar) {
    // ── EVM path ────────────────────────────────────────────────────────────

    const evmSteps: StakeStepInfo[] = isStake
      ? [
          {
            label: "Allow Pipeline to use PLUSD",
            actionLabel: "Approve",
            state: evmStep1State,
            loading: evmPlusdToken.isApprovePending,
            disabled: !evmCanApprove || wrongNetwork !== undefined,
            onAction: () => evmPlusdToken.approve?.(amountBig),
            errorMessage:
              evmStep1State === "error"
                ? evmStep1UserError?.message
                : undefined,
            errorDetails:
              evmStep1State === "error"
                ? evmStep1UserError?.details
                : undefined,
          },
          {
            label: "Confirm and stake PLUSD",
            actionLabel: "Stake",
            state: evmStep2State,
            loading: evmStake.isPending,
            disabled: !evmCanStake || wrongNetwork !== undefined,
            onAction: () => evmStake.write(amountBig),
            errorMessage:
              evmStep2State === "error"
                ? evmStep2UserError?.message
                : undefined,
            errorDetails:
              evmStep2State === "error"
                ? evmStep2UserError?.details
                : undefined,
          },
        ]
      : [
          {
            label: "Confirm and unstake sPLUSD",
            actionLabel: "Unstake",
            state: evmUnstakeStepState,
            loading: evmUnstake.isPending,
            disabled: !evmCanUnstake || wrongNetwork !== undefined,
            onAction: () => evmUnstake.write(amountBig),
            errorMessage:
              evmUnstakeStepState === "error"
                ? evmUnstakeUserError?.message
                : undefined,
            errorDetails:
              evmUnstakeStepState === "error"
                ? evmUnstakeUserError?.details
                : undefined,
          },
        ];

    return {
      isConnected: isEvmConnected,
      connect: evmConnect,
      address: evmAddress,
      decimals: evmDecimals,
      convertDecimals: evmConvertDecimals,
      formattedInputBalance: evmFormattedInputBalance
        ? evmFormattedInputBalance.replace(/^\$/, "")
        : undefined,
      formattedOutputBalance: evmFormattedOutputBalance
        ? evmFormattedOutputBalance.replace(/^\$/, "")
        : undefined,
      balance: evmBalance,
      isReady: evmIsReady,
      hasBalance: evmHasBalance,
      exceedsBalance: evmBalance !== undefined && amountBig > evmBalance,
      previewOutputValue: evmPreviewOutputValue,
      exchangeRateText: evmExchangeRateText,
      networkFee: evmNetworkFee,
      isInputDisabled: !isEvmConnected || !evmIsReady,
      steps: evmSteps,
      step1Tx: {
        isPending: isStake ? evmPlusdToken.isApprovePending : false,
        isSuccess: isStake ? evmPlusdToken.isApproveSuccess : false,
        error: evmStep1Error,
        userError: evmStep1UserError,
      },
      step2Tx: {
        isPending: isStake ? evmStake.isPending : evmUnstake.isPending,
        isSuccess: isStake ? evmStake.isSuccess : evmUnstake.isSuccess,
        error: isStake ? evmStep2Error : evmUnstakeError,
        userError: isStake ? evmStep2UserError : evmUnstakeUserError,
      },
      refetchBalances: () => {
        evmPlusdToken.refetchBalance();
        evmSplusdToken.refetchBalance();
        if (isStake) evmPlusdToken.refetchAllowance?.();
      },
      onQuickAmount: onEvmQuickAmount,
      needsXlmFunding: false,
      wrongNetwork,
    };
  }

  // ── Stellar path ─────────────────────────────────────────────────────────

  const stellarSteps: StakeStepInfo[] = isStake
    ? [
        ...(stellarSplusdTrustlineStatus === "not_required"
          ? []
          : [
              {
                label: "Enable sPLUSD",
                actionLabel: "Enable",
                state: stellarSplusdTrustlineState,
                loading: splusdTrustline.isPending,
                disabled: !canStellarEnableSplusd,
                onAction: () => splusdTrustline.submit(),
                testId: "stake-trustline-step",
                errorMessage:
                  stellarSplusdTrustlineState === "error"
                    ? stellarSplusdTrustlineUserError?.message
                    : undefined,
                errorDetails:
                  stellarSplusdTrustlineState === "error"
                    ? stellarSplusdTrustlineUserError?.details
                    : undefined,
              },
            ]),
        {
          label: "Confirm and stake PLUSD",
          actionLabel: "Stake",
          state: stellarStakeStepState,
          loading: stellarStake.isPending,
          disabled: !canStellarStake,
          onAction: () => stellarStake.write(amountBig),
          errorMessage:
            stellarStakeStepState === "error"
              ? stellarStakeUserError?.message
              : undefined,
          errorDetails:
            stellarStakeStepState === "error"
              ? stellarStakeUserError?.details
              : undefined,
        },
      ]
    : [
        {
          label: "Enable PLUSD",
          actionLabel: "Enable",
          state: stellarPlusdTrustlineState,
          loading: plusdTrustline.isPending,
          disabled: !canStellarEnablePlusd,
          onAction: () => plusdTrustline.submit(),
          testId: "unstake-trustline-step",
          errorMessage:
            stellarPlusdTrustlineState === "error"
              ? stellarPlusdTrustlineUserError?.message
              : undefined,
          errorDetails:
            stellarPlusdTrustlineState === "error"
              ? stellarPlusdTrustlineUserError?.details
              : undefined,
        },
        {
          label: "Confirm and unstake sPLUSD",
          actionLabel: "Unstake",
          state: stellarUnstakeStepState,
          loading: stellarUnstake.isPending,
          disabled: !canStellarUnstake,
          onAction: () => stellarUnstake.write(amountBig),
          errorMessage:
            stellarUnstakeStepState === "error"
              ? stellarUnstakeUserError?.message
              : undefined,
          errorDetails:
            stellarUnstakeStepState === "error"
              ? stellarUnstakeUserError?.details
              : undefined,
        },
      ];

  return {
    isConnected: isStellarConnected,
    connect: stellarConnect,
    address: stellarAddress,
    decimals: SAC_DECIMALS,
    convertDecimals: SAC_DECIMALS,
    formattedInputBalance: stellarFormattedInputBalance,
    formattedOutputBalance: stellarFormattedOutputBalance,
    balance: stellarInputBalance,
    isReady: stellarIsReady,
    hasBalance: stellarHasBalance,
    exceedsBalance:
      stellarInputBalance !== undefined && amountBig > stellarInputBalance,
    previewOutputValue: stellarPreviewOutputValue,
    exchangeRateText: stellarExchangeRateText,
    networkFee: stellarNetworkFee,
    isInputDisabled: !isStellarConnected || !stellarIsReady,
    steps: stellarSteps,
    step1Tx: {
      isPending: isStake ? splusdTrustline.isPending : plusdTrustline.isPending,
      isSuccess: isStake ? splusdTrustline.isSuccess : plusdTrustline.isSuccess,
      error: isStake ? stellarSplusdTrustlineError : stellarPlusdTrustlineError,
      userError: isStake
        ? stellarSplusdTrustlineUserError
        : stellarPlusdTrustlineUserError,
    },
    step2Tx: {
      isPending: isStake ? stellarStake.isPending : stellarUnstake.isPending,
      isSuccess: isStake ? stellarStake.isSuccess : stellarUnstake.isSuccess,
      error: isStake ? stellarStakeError : stellarUnstakeError,
      userError: isStake ? stellarStakeUserError : stellarUnstakeUserError,
    },
    refetchBalances: () => {
      stellarSplusdBalance.refetch();
      // PLUSD SAC balance refetch via hook's internal mechanism.
      stellarPlusdSac.refetchBalance?.();
    },
    onQuickAmount: onStellarQuickAmount,
    needsXlmFunding: stellarNeedsXlmFunding,
    wrongNetwork: undefined,
  };
}
