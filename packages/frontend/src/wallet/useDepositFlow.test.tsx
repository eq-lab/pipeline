/**
 * Regression tests for `useDepositFlow`'s Stellar claim `onAction` guard (#800).
 *
 * The Stellar claim call site derives `deadline` from the active voucher
 * response's `deadline` string field and requires it to be a well-formed
 * non-negative integer before converting to `bigint` and calling
 * `stellarClaim.write(...)` / `stellarClaimWithdrawal.write(...)`. A missing
 * or malformed `deadline` (e.g. `""` or `"abc"`) must fail safe — no `write`
 * call, no thrown error, no bogus `0n` sent.
 *
 * This test mocks the entire `@/wallet` and `@/api` barrels so `useDepositFlow`
 * can be exercised in isolation via `renderHook`, independent of the route
 * component and its `@/api` mock (see BUG-8 in docs/exec-plans/known-bugs.md —
 * the route-level mock's voucher shape is pre-existing-broken for `signatureBytes`
 * and is out of scope to fix here).
 */

import { renderHook, act } from "@testing-library/react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { useDepositFlow } from "./useDepositFlow";

// ── Mock @/wallet (entire barrel) ───────────────────────────────────────────────

const mockStellarClaimWrite = vi.fn();
const mockStellarClaimWithdrawalWrite = vi.fn();
const mockClearInflightEvm = vi.hoisted(() => vi.fn());

const SIG_BYTES = new Uint8Array(64).fill(0xab);

const EVM_ADDRESS = "0x1111111111111111111111111111111111111111";

const mockXlmState = vi.hoisted(() => ({
  kind: "stellar" as "stellar" | "evm",
  xlmBalance: "100" as string | undefined,
  accountExists: true as boolean | undefined,
}));

const ctl = vi.hoisted(() => ({
  evmConnected: false,
  approveError: null as Error | null,
  isApprovePending: false,
  isApproveSuccess: false,
  evmDepositInflight: undefined as
    | { requestId: string; amount: string; txHash: string; createdAt: number }
    | undefined,
  evmRequestDeposit: {
    data: undefined as { hash: string; requestId?: string } | undefined,
    isSuccess: false,
  },
  stellarRequestDepositSuccess: false,
  stellarMinDeposit: 10_000_000_000n as bigint | undefined,
  evmMinDeposit: 1_000_000_000n,
  requests: undefined as
    | {
        type: string;
        request_id: string;
        amount: string;
        status: string;
        created_at: string;
      }[]
    | undefined,
  confirm: vi.fn(),
  evmVoucherSig: undefined as string | undefined,
  ok: {
    evmReqW: false,
    evmClaim: false,
    evmClaimW: false,
    stReqW: false,
    stClaim: false,
    stClaimW: false,
  },
  evmWithdrawData: undefined as
    | { hash: string; requestId?: string }
    | undefined,
  stDepositData: undefined as { hash: string; requestId?: bigint } | undefined,
  stWithdrawData: undefined as { hash: string; requestId?: bigint } | undefined,
  stellarClaimError: null as Error | null,
  stellarClaimReset: vi.fn(),
  voucherInvalidate: vi.fn(),
  refetchIntervalFn: undefined as
    | ((data: unknown) => number | false)
    | undefined,
  // Per-token balances and refetch spies (#2360).
  stUsdcBalance: "1000" as string | undefined,
  stPlusdBalance: "1000" as string | undefined,
  stUsdcRefetch: vi.fn(),
  stPlusdRefetch: vi.fn(),
  evmUsdcFormatted: undefined as string | undefined,
  evmPlusdFormatted: undefined as string | undefined,
  evmUsdcRefetch: vi.fn(),
  evmPlusdRefetch: vi.fn(),
}));

const EVM_USDC = "0x000000000000000000000000000000000000dC01";
const EVM_PLUSD = "0x000000000000000000000000000000000000dC02";

const defaultStellarRequests = () => [
  {
    type: "Deposit",
    request_id: "42",
    amount: "10000000000",
    status: "PendingClaim",
    created_at: new Date().toISOString(),
  },
  {
    type: "Withdraw",
    request_id: "43",
    amount: "10000000000",
    status: "PendingClaim",
    created_at: new Date().toISOString(),
  },
];

vi.mock("@/wallet", () => ({
  useWalletView: () => ({ kind: mockXlmState.kind }),

  useEvmNetworkGuard: () => ({ wrongNetwork: undefined }),
  // EVM (unused on the Stellar path, but called unconditionally)
  useEvmWallet: () => ({
    address: ctl.evmConnected ? EVM_ADDRESS : undefined,
    isConnected: ctl.evmConnected,
    connect: vi.fn(),
  }),
  useDepositManagerAddresses: () => ({ plusd: EVM_PLUSD, usdc: EVM_USDC }),
  useDepositManagerMinDeposit: () => ({
    minDeposit: ctl.evmConnected ? ctl.evmMinDeposit : undefined,
  }),
  useEvmToken: ({ token }: { token: string }) => ({
    decimals: ctl.evmConnected ? 6 : undefined,
    balance: ctl.evmConnected ? 5_000_000_000n : undefined,
    formattedBalance:
      token === EVM_PLUSD ? ctl.evmPlusdFormatted : ctl.evmUsdcFormatted,
    allowance: 0n,
    approve: vi.fn(),
    isApprovePending: ctl.isApprovePending,
    isApproveSuccess: ctl.isApproveSuccess,
    approveError: ctl.approveError,
    refetchBalance:
      token === EVM_PLUSD ? ctl.evmPlusdRefetch : ctl.evmUsdcRefetch,
    isLoading: false,
  }),
  useRequestDeposit: () => ({
    data: ctl.evmRequestDeposit.data,
    isPending: false,
    isSuccess: ctl.evmRequestDeposit.isSuccess,
    error: null,
    write: vi.fn(),
    reset: vi.fn(),
  }),
  useClaim: () => ({
    isPending: false,
    isSuccess: ctl.ok.evmClaim,
    error: null,
    write: vi.fn(),
    reset: vi.fn(),
  }),
  useRequestWithdrawal: () => ({
    data: ctl.evmWithdrawData,
    isPending: false,
    isSuccess: ctl.ok.evmReqW,
    error: null,
    write: vi.fn(),
    reset: vi.fn(),
  }),
  useClaimWithdrawal: () => ({
    isPending: false,
    isSuccess: ctl.ok.evmClaimW,
    error: null,
    write: vi.fn(),
    reset: vi.fn(),
  }),
  useNetworkFeeEstimate: () => ({ feeEth: undefined }),

  // Stellar
  useStellarWallet: () => ({
    address: "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF",
    isConnected: true,
    connect: vi.fn(),
  }),
  useStellarDepositManagerAddresses: () => ({
    addresses: {
      plusd: "CPLUSDCONTRACTAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
      plusdAsset: {
        issuer: "GPLUSDISSUERAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
      },
    },
  }),
  // A new `refetchBalance` per render, like the real Stellar hooks (#2360).
  useStellarSacToken: () => ({
    balance: ctl.stPlusdBalance,
    refetchBalance: () => ctl.stPlusdRefetch(),
    isLoading: false,
    isAuthorized: true,
  }),
  useStellarToken: () => ({
    balance: ctl.stUsdcBalance,
    refetchBalance: () => ctl.stUsdcRefetch(),
    isLoading: false,
  }),
  useStellarXlmBalance: () => ({
    xlmBalance: mockXlmState.xlmBalance,
    accountExists: mockXlmState.accountExists,
    refetchBalance: vi.fn(),
    isLoading: false,
    error: null,
  }),
  SAC_DECIMALS: 7,
  sacDisplayToRaw: (v: string) => BigInt(Math.round(parseFloat(v) * 1e7)),
  useStellarRequestDeposit: () => ({
    data: ctl.stDepositData,
    isPending: false,
    isSuccess: ctl.stellarRequestDepositSuccess,
    error: null,
    write: vi.fn(),
    reset: vi.fn(),
  }),
  useStellarClaim: () => ({
    write: mockStellarClaimWrite,
    isPending: false,
    isSuccess: ctl.ok.stClaim,
    error: ctl.stellarClaimError,
    reset: ctl.stellarClaimReset,
    data: undefined,
  }),
  useStellarDepositRequest: () => ({ request: undefined }),
  useChangeTrust: () => ({
    needsTrustline: false,
    isPending: false,
    isSuccess: false,
    error: null,
    submit: vi.fn(),
  }),
  useStellarRequestWithdrawal: () => ({
    data: ctl.stWithdrawData,
    isPending: false,
    isSuccess: ctl.ok.stReqW,
    error: null,
    write: vi.fn(),
    reset: vi.fn(),
  }),
  useStellarClaimWithdrawal: () => ({
    write: mockStellarClaimWithdrawalWrite,
    isPending: false,
    isSuccess: ctl.ok.stClaimW,
    error: null,
    reset: vi.fn(),
    data: undefined,
  }),
  useStellarWithdrawalRequest: () => ({ request: undefined }),
  useStellarChangeTrustUsdc: () => ({
    needsTrustline: false,
    isPending: false,
    isSuccess: false,
    error: null,
    submit: vi.fn(),
  }),
  readInflightDeposit: () => undefined,
  readInflightWithdrawal: () => undefined,
  clearInflightDeposit: vi.fn(),
  clearInflightWithdrawal: vi.fn(),
  readInflightEvmRequest: (kind: string) =>
    kind === "deposit" ? ctl.evmDepositInflight : undefined,
  clearInflightEvmRequest: mockClearInflightEvm,
  useStellarDepositManagerMinDeposit: () => ({
    minDeposit: ctl.stellarMinDeposit,
  }),
  useStellarNetworkFeeEstimate: () => ({ feeXlm: undefined }),
}));

// ── Mock @/api (entire barrel) ───────────────────────────────────────────────────

let mockStellarDepositVoucherData: { deadline?: string } | undefined =
  undefined;
let mockStellarWithdrawVoucherData: { deadline?: string } | undefined =
  undefined;

vi.mock("@/api", () => ({
  useRequests: (opts?: {
    refetchInterval?: (data: unknown) => number | false;
  }) => {
    ctl.refetchIntervalFn = opts?.refetchInterval;
    return {
      data: { requests: ctl.requests ?? defaultStellarRequests() },
      isLoading: false,
      error: null,
      refetch: vi.fn(),
    };
  },
  useActionConfirmedRefresh: () => ctl.confirm,
  useDepositVoucher: () => ({
    data: ctl.evmVoucherSig ? { signature: ctl.evmVoucherSig } : undefined,
    status: "idle",
    error: null,
    refetch: vi.fn(),
  }),
  useWithdrawalVoucher: () => ({
    data: ctl.evmVoucherSig ? { signature: ctl.evmVoucherSig } : undefined,
    status: "idle",
    error: null,
    refetch: vi.fn(),
  }),
  // `signatureBytes` at the top level (matches the real hook contract) +
  // `deadline` nested under `data` (matches the real voucher response shape).
  useStellarDepositVoucher: () => ({
    data: mockStellarDepositVoucherData,
    signatureBytes: SIG_BYTES,
    status: "ready",
    error: null,
    refetch: vi.fn(),
    invalidate: ctl.voucherInvalidate,
  }),
  useStellarWithdrawalVoucher: () => ({
    data: mockStellarWithdrawVoucherData,
    signatureBytes: SIG_BYTES,
    status: "ready",
    error: null,
    refetch: vi.fn(),
  }),
}));

// ── Tests ─────────────────────────────────────────────────────────────────────

function resetCtl() {
  ctl.evmConnected = false;
  ctl.approveError = null;
  ctl.isApprovePending = false;
  ctl.isApproveSuccess = false;
  ctl.evmDepositInflight = undefined;
  ctl.evmRequestDeposit = { data: undefined, isSuccess: false };
  ctl.stellarRequestDepositSuccess = false;
  ctl.evmVoucherSig = undefined;
  ctl.ok = {
    evmReqW: false,
    evmClaim: false,
    evmClaimW: false,
    stReqW: false,
    stClaim: false,
    stClaimW: false,
  };
  ctl.evmWithdrawData = undefined;
  ctl.stDepositData = undefined;
  ctl.stWithdrawData = undefined;
  ctl.stellarMinDeposit = 10_000_000_000n;
  ctl.evmMinDeposit = 1_000_000_000n;
  ctl.requests = undefined;
  ctl.stellarClaimError = null;
  ctl.refetchIntervalFn = undefined;
  ctl.stUsdcBalance = "1000";
  ctl.stPlusdBalance = "1000";
  ctl.evmUsdcFormatted = undefined;
  ctl.evmPlusdFormatted = undefined;
}

describe("useDepositFlow — target-token balance and refetch (#2360)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetCtl();
    mockXlmState.kind = "stellar";
    mockXlmState.xlmBalance = "100";
    mockXlmState.accountExists = true;
  });

  it("Stellar deposit: source is USDC, target is PLUSD", () => {
    ctl.stUsdcBalance = "750";
    ctl.stPlusdBalance = "250";
    const { result } = renderHook(() => useDepositFlow("deposit", 0n, vi.fn()));
    expect(result.current.formattedBalance).toBe("$750.00");
    expect(result.current.formattedOutputBalance).toBe("$250.00");
  });

  it("Stellar withdraw: source is PLUSD, target is USDC", () => {
    ctl.stUsdcBalance = "750";
    ctl.stPlusdBalance = "250";
    const { result } = renderHook(() =>
      useDepositFlow("withdraw", 0n, vi.fn()),
    );
    expect(result.current.formattedBalance).toBe("$250.00");
    expect(result.current.formattedOutputBalance).toBe("$750.00");
  });

  it("Stellar: target balance is undefined until it loads", () => {
    ctl.stPlusdBalance = undefined;
    const { result } = renderHook(() => useDepositFlow("deposit", 0n, vi.fn()));
    expect(result.current.formattedOutputBalance).toBeUndefined();
  });

  it("Stellar: refetchBalance re-reads both tokens and stays stable across renders", () => {
    const { result, rerender } = renderHook(() =>
      useDepositFlow("deposit", 0n, vi.fn()),
    );
    const first = result.current.refetchBalance;
    rerender();
    expect(result.current.refetchBalance).toBe(first);

    act(() => {
      result.current.refetchBalance();
    });
    expect(ctl.stUsdcRefetch).toHaveBeenCalledTimes(1);
    expect(ctl.stPlusdRefetch).toHaveBeenCalledTimes(1);
  });

  it("EVM: target balance follows the direction and refetch re-reads both tokens", () => {
    mockXlmState.kind = "evm";
    ctl.evmConnected = true;
    ctl.evmUsdcFormatted = "$750.00";
    ctl.evmPlusdFormatted = "$250.00";

    const { result, rerender } = renderHook(
      ({ dir }: { dir: "deposit" | "withdraw" }) =>
        useDepositFlow(dir, 0n, vi.fn()),
      { initialProps: { dir: "deposit" } },
    );
    expect(result.current.formattedBalance).toBe("$750.00");
    expect(result.current.formattedOutputBalance).toBe("$250.00");

    act(() => {
      result.current.refetchBalance();
    });
    expect(ctl.evmUsdcRefetch).toHaveBeenCalledTimes(1);
    expect(ctl.evmPlusdRefetch).toHaveBeenCalledTimes(1);

    rerender({ dir: "withdraw" });
    expect(result.current.formattedBalance).toBe("$250.00");
    expect(result.current.formattedOutputBalance).toBe("$750.00");
  });
});

describe("useDepositFlow — needsXlmFunding (#1196/#1130)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetCtl();
    mockXlmState.kind = "stellar";
    mockXlmState.xlmBalance = "100";
    mockXlmState.accountExists = true;
  });

  it("is false when the account holds XLM", () => {
    const { result } = renderHook(() => useDepositFlow("deposit", 0n, vi.fn()));
    expect(result.current.needsXlmFunding).toBe(false);
  });

  it("is true when the XLM balance is zero", () => {
    mockXlmState.xlmBalance = "0";
    const { result } = renderHook(() => useDepositFlow("deposit", 0n, vi.fn()));
    expect(result.current.needsXlmFunding).toBe(true);
  });

  it("is true when the account is unfunded (Horizon 404)", () => {
    mockXlmState.xlmBalance = "0";
    mockXlmState.accountExists = false;
    const { result } = renderHook(() => useDepositFlow("deposit", 0n, vi.fn()));
    expect(result.current.needsXlmFunding).toBe(true);
  });

  it("is false while the balance is still unresolved", () => {
    mockXlmState.xlmBalance = undefined;
    mockXlmState.accountExists = undefined;
    const { result } = renderHook(() => useDepositFlow("deposit", 0n, vi.fn()));
    expect(result.current.needsXlmFunding).toBe(false);
  });

  it("is true in the withdraw direction too (direction-independent)", () => {
    mockXlmState.xlmBalance = "0";
    const { result } = renderHook(() =>
      useDepositFlow("withdraw", 0n, vi.fn()),
    );
    expect(result.current.needsXlmFunding).toBe(true);
  });

  it("is always false on EVM", () => {
    mockXlmState.kind = "evm";
    mockXlmState.xlmBalance = "0";
    mockXlmState.accountExists = false;
    const { result } = renderHook(() => useDepositFlow("deposit", 0n, vi.fn()));
    expect(result.current.needsXlmFunding).toBe(false);
  });
});

describe("useDepositFlow — Stellar claim deadline guard (#800)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetCtl();
    mockXlmState.kind = "stellar";
    mockXlmState.xlmBalance = "100";
    mockXlmState.accountExists = true;
    mockStellarDepositVoucherData = undefined;
    mockStellarWithdrawVoucherData = undefined;
  });

  it("deposit: well-formed deadline → write is called with the parsed bigint", () => {
    mockStellarDepositVoucherData = { deadline: "1800000000" };

    const { result } = renderHook(() => useDepositFlow("deposit", 0n, vi.fn()));

    act(() => {
      result.current.step3.onAction();
    });

    expect(mockStellarClaimWrite).toHaveBeenCalledWith(
      42n,
      SIG_BYTES,
      1_800_000_000n,
    );
  });

  it("deposit: empty-string deadline → write is NOT called", () => {
    mockStellarDepositVoucherData = { deadline: "" };

    const { result } = renderHook(() => useDepositFlow("deposit", 0n, vi.fn()));

    act(() => {
      result.current.step3.onAction();
    });

    expect(mockStellarClaimWrite).not.toHaveBeenCalled();
  });

  it("deposit: malformed (non-numeric) deadline → write is NOT called, and does not throw", () => {
    mockStellarDepositVoucherData = { deadline: "abc" };

    const { result } = renderHook(() => useDepositFlow("deposit", 0n, vi.fn()));

    expect(() => {
      act(() => {
        result.current.step3.onAction();
      });
    }).not.toThrow();
    expect(mockStellarClaimWrite).not.toHaveBeenCalled();
  });

  it("deposit: missing deadline → write is NOT called", () => {
    mockStellarDepositVoucherData = {};

    const { result } = renderHook(() => useDepositFlow("deposit", 0n, vi.fn()));

    act(() => {
      result.current.step3.onAction();
    });

    expect(mockStellarClaimWrite).not.toHaveBeenCalled();
  });

  it("withdraw: well-formed deadline → write is called with the parsed bigint", () => {
    mockStellarWithdrawVoucherData = { deadline: "1800000000" };

    const { result } = renderHook(() =>
      useDepositFlow("withdraw", 0n, vi.fn()),
    );

    act(() => {
      result.current.step3.onAction();
    });

    expect(mockStellarClaimWithdrawalWrite).toHaveBeenCalledWith(
      43n,
      SIG_BYTES,
      1_800_000_000n,
    );
  });

  it("withdraw: malformed deadline → write is NOT called, and does not throw", () => {
    mockStellarWithdrawVoucherData = { deadline: "abc" };

    const { result } = renderHook(() =>
      useDepositFlow("withdraw", 0n, vi.fn()),
    );

    expect(() => {
      act(() => {
        result.current.step3.onAction();
      });
    }).not.toThrow();
    expect(mockStellarClaimWithdrawalWrite).not.toHaveBeenCalled();
  });

  it("withdraw: empty-string deadline → write is NOT called", () => {
    mockStellarWithdrawVoucherData = { deadline: "" };

    const { result } = renderHook(() =>
      useDepositFlow("withdraw", 0n, vi.fn()),
    );

    act(() => {
      result.current.step3.onAction();
    });

    expect(mockStellarClaimWithdrawalWrite).not.toHaveBeenCalled();
  });
});

describe("useDepositFlow — EVM approve errors (#1658)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetCtl();
    mockXlmState.kind = "evm";
    ctl.evmConnected = true;
    ctl.requests = [];
  });

  it("an approve error puts step 1 in the error state with mapped copy", () => {
    ctl.approveError = new Error("User rejected the request.");
    const { result } = renderHook(() =>
      useDepositFlow("deposit", 2_000_000_000n, vi.fn()),
    );
    expect(result.current.step1.state).toBe("error");
    expect(result.current.step1.errorMessage).toBeTruthy();
    expect(result.current.step1.errorDetails).toContain("User rejected");
    expect(result.current.step1Tx.error).toBe(ctl.approveError);
    expect(result.current.step1Tx.userError).toBeDefined();
  });

  it("applies to the withdraw direction too", () => {
    ctl.approveError = new Error("User rejected the request.");
    const { result } = renderHook(() =>
      useDepositFlow("withdraw", 2_000_000_000n, vi.fn()),
    );
    expect(result.current.step1.state).toBe("error");
    expect(result.current.step1Tx.error).toBe(ctl.approveError);
  });

  it("a pending approve is not an error", () => {
    ctl.approveError = new Error("stale");
    ctl.isApprovePending = true;
    const { result } = renderHook(() =>
      useDepositFlow("deposit", 2_000_000_000n, vi.fn()),
    );
    expect(result.current.step1.state).toBe("idle");
    expect(result.current.step1.errorMessage).toBeUndefined();
  });

  it("a confirmed request wins over a lingering approve error", () => {
    ctl.approveError = new Error("stale");
    ctl.evmRequestDeposit = {
      data: { hash: "0xabc", requestId: "7" },
      isSuccess: true,
    };
    const { result } = renderHook(() =>
      useDepositFlow("deposit", 2_000_000_000n, vi.fn()),
    );
    expect(result.current.step1.state).toBe("success");
    expect(result.current.step1.errorMessage).toBeUndefined();
  });

  it("no error leaves step 1 idle", () => {
    const { result } = renderHook(() =>
      useDepositFlow("deposit", 2_000_000_000n, vi.fn()),
    );
    expect(result.current.step1.state).toBe("idle");
    expect(result.current.step1Tx.error).toBeNull();
  });
});

describe("useDepositFlow — EVM in-flight reload guard (#1658)", () => {
  const inflight = {
    requestId: "9",
    amount: "2000000000",
    txHash: "0xdead",
    createdAt: 1,
  };

  beforeEach(() => {
    vi.clearAllMocks();
    resetCtl();
    mockXlmState.kind = "evm";
    ctl.evmConnected = true;
    ctl.requests = [];
  });

  it("locks the form and disables approve/confirm while the API has not listed the request", () => {
    ctl.evmDepositInflight = inflight;
    const { result } = renderHook(() =>
      useDepositFlow("deposit", 2_000_000_000n, vi.fn()),
    );
    expect(result.current.requestIsConfirmed).toBe(true);
    expect(result.current.requestId).toBe("9");
    expect(result.current.step1.disabled).toBe(true);
    expect(result.current.step2.disabled).toBe(true);
    expect(result.current.isAmountLocked).toBe(true);
    expect(result.current.lockedAmountRaw).toBe(2_000_000_000n);
    expect(result.current.step2.loading).toBe(true);
    expect(result.current.isPendingVerification).toBe(true);
    expect(result.current.exceedsBalance).toBe(false);
  });

  it("hands over to the API and clears the record once the id is listed", () => {
    ctl.evmDepositInflight = inflight;
    ctl.requests = [
      {
        type: "Deposit",
        request_id: "9",
        amount: "2000000000",
        status: "PendingVerification",
        created_at: new Date().toISOString(),
      },
    ];
    const { result } = renderHook(() => useDepositFlow("deposit", 0n, vi.fn()));
    expect(mockClearInflightEvm).toHaveBeenCalledWith(
      "deposit",
      expect.any(Number),
      EVM_ADDRESS,
    );
    expect(result.current.isPendingVerification).toBe(true);
    expect(result.current.lockedAmountRaw).toBe(2_000_000_000n);
  });

  it("a Completed listing ends the guard", () => {
    ctl.evmDepositInflight = inflight;
    ctl.requests = [
      {
        type: "Deposit",
        request_id: "9",
        amount: "2000000000",
        status: "Completed",
        created_at: new Date().toISOString(),
      },
    ];
    const { result } = renderHook(() => useDepositFlow("deposit", 0n, vi.fn()));
    expect(result.current.isAmountLocked).toBe(false);
    expect(result.current.requestIsConfirmed).toBe(false);
  });

  it("polls fast while a known id is unlisted and slow once listed", () => {
    ctl.evmDepositInflight = inflight;
    renderHook(() => useDepositFlow("deposit", 0n, vi.fn()));
    const fn = ctl.refetchIntervalFn!;
    expect(fn({ requests: [] })).toBe(5_000);
    expect(
      fn({
        requests: [
          { type: "Deposit", request_id: "9", status: "PendingVerification" },
        ],
      }),
    ).toBe(60_000);
  });

  it("polls slowly with no known ids", () => {
    renderHook(() => useDepositFlow("deposit", 0n, vi.fn()));
    expect(ctl.refetchIntervalFn!({ requests: [] })).toBe(60_000);
  });
});

describe("useDepositFlow — activity refresh on confirmed writes (#1810)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetCtl();
  });

  it("confirms an EVM deposit request once with its request id", () => {
    mockXlmState.kind = "evm";
    ctl.evmConnected = true;
    ctl.requests = [];
    const { rerender } = renderHook(() =>
      useDepositFlow("deposit", 0n, vi.fn()),
    );
    expect(ctl.confirm).not.toHaveBeenCalled();
    ctl.evmRequestDeposit = {
      data: { hash: "0xabc", requestId: "7" },
      isSuccess: true,
    };
    rerender();
    rerender();
    expect(ctl.confirm).toHaveBeenCalledTimes(1);
    expect(ctl.confirm).toHaveBeenCalledWith({
      type: "Deposit",
      requestId: "7",
    });
  });

  it("confirms an EVM withdrawal request once with its request id", () => {
    mockXlmState.kind = "evm";
    ctl.evmConnected = true;
    ctl.requests = [];
    const { rerender } = renderHook(() =>
      useDepositFlow("withdraw", 0n, vi.fn()),
    );
    ctl.evmWithdrawData = { hash: "0xdef", requestId: "9" };
    ctl.ok.evmReqW = true;
    rerender();
    rerender();
    expect(ctl.confirm).toHaveBeenCalledTimes(1);
    expect(ctl.confirm).toHaveBeenCalledWith({
      type: "Withdraw",
      requestId: "9",
    });
  });

  it("confirms a Stellar deposit request once with its bigint request id", () => {
    mockXlmState.kind = "stellar";
    const { rerender } = renderHook(() =>
      useDepositFlow("deposit", 0n, vi.fn()),
    );
    expect(ctl.confirm).not.toHaveBeenCalled();
    ctl.stDepositData = { hash: "h", requestId: 5n };
    ctl.stellarRequestDepositSuccess = true;
    rerender();
    rerender();
    expect(ctl.confirm).toHaveBeenCalledTimes(1);
    expect(ctl.confirm).toHaveBeenCalledWith({
      type: "Deposit",
      requestId: 5n,
    });
  });

  it("confirms a Stellar withdrawal request once", () => {
    mockXlmState.kind = "stellar";
    const { rerender } = renderHook(() =>
      useDepositFlow("withdraw", 0n, vi.fn()),
    );
    ctl.stWithdrawData = { hash: "h", requestId: 6n };
    ctl.ok.stReqW = true;
    rerender();
    rerender();
    expect(ctl.confirm).toHaveBeenCalledTimes(1);
    expect(ctl.confirm).toHaveBeenCalledWith({
      type: "Withdraw",
      requestId: 6n,
    });
  });

  it("confirms an EVM deposit claim with the id captured at onAction", () => {
    mockXlmState.kind = "evm";
    ctl.evmConnected = true;
    ctl.evmVoucherSig = "0xsig";
    ctl.requests = [
      {
        type: "Deposit",
        request_id: "7",
        amount: "1",
        status: "PendingClaim",
        created_at: new Date().toISOString(),
      },
    ];
    const { result, rerender } = renderHook(() =>
      useDepositFlow("deposit", 0n, vi.fn()),
    );
    act(() => {
      result.current.step3.onAction();
    });
    expect(ctl.confirm).not.toHaveBeenCalled();
    ctl.ok.evmClaim = true;
    rerender();
    rerender();
    expect(ctl.confirm).toHaveBeenCalledTimes(1);
    expect(ctl.confirm).toHaveBeenCalledWith({
      type: "Deposit",
      requestId: "7",
      claimed: true,
    });
  });

  it("confirms an EVM withdrawal claim with the id captured at onAction", () => {
    mockXlmState.kind = "evm";
    ctl.evmConnected = true;
    ctl.evmVoucherSig = "0xsig";
    ctl.requests = [
      {
        type: "Withdraw",
        request_id: "8",
        amount: "1",
        status: "PendingClaim",
        created_at: new Date().toISOString(),
      },
    ];
    const { result, rerender } = renderHook(() =>
      useDepositFlow("withdraw", 0n, vi.fn()),
    );
    act(() => {
      result.current.step3.onAction();
    });
    ctl.ok.evmClaimW = true;
    rerender();
    rerender();
    expect(ctl.confirm).toHaveBeenCalledTimes(1);
    expect(ctl.confirm).toHaveBeenCalledWith({
      type: "Withdraw",
      requestId: "8",
      claimed: true,
    });
  });

  it("confirms a Stellar deposit claim with the id captured at onAction", () => {
    mockXlmState.kind = "stellar";
    mockStellarDepositVoucherData = { deadline: "1800000000" };
    const { result, rerender } = renderHook(() =>
      useDepositFlow("deposit", 0n, vi.fn()),
    );
    act(() => {
      result.current.step3.onAction();
    });
    ctl.ok.stClaim = true;
    rerender();
    rerender();
    expect(ctl.confirm).toHaveBeenCalledTimes(1);
    expect(ctl.confirm).toHaveBeenCalledWith({
      type: "Deposit",
      requestId: "42",
      claimed: true,
    });
    mockStellarDepositVoucherData = undefined;
  });

  it("confirms a Stellar withdrawal claim with the id captured at onAction", () => {
    mockXlmState.kind = "stellar";
    mockStellarWithdrawVoucherData = { deadline: "1800000000" };
    const { result, rerender } = renderHook(() =>
      useDepositFlow("withdraw", 0n, vi.fn()),
    );
    act(() => {
      result.current.step3.onAction();
    });
    ctl.ok.stClaimW = true;
    rerender();
    rerender();
    expect(ctl.confirm).toHaveBeenCalledTimes(1);
    expect(ctl.confirm).toHaveBeenCalledWith({
      type: "Withdraw",
      requestId: "43",
      claimed: true,
    });
    mockStellarWithdrawVoucherData = undefined;
  });
});

describe("useDepositFlow — Stellar min deposit from the contract (#1658)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetCtl();
    mockXlmState.kind = "stellar";
    ctl.requests = [];
  });

  it("follows the hook value for the chip, minDeposit and meetsMin", () => {
    ctl.stellarMinDeposit = 500n * 10n ** 7n;
    const { result } = renderHook(() =>
      useDepositFlow("deposit", 600n * 10n ** 7n, vi.fn()),
    );
    expect(result.current.minDeposit).toBe(500n * 10n ** 7n);
    expect(result.current.minChipLabel).toContain("500");
    expect(result.current.meetsMin).toBe(true);
  });

  it("an amount below the contract minimum does not meet it", () => {
    ctl.stellarMinDeposit = 500n * 10n ** 7n;
    const { result } = renderHook(() =>
      useDepositFlow("deposit", 400n * 10n ** 7n, vi.fn()),
    );
    expect(result.current.meetsMin).toBe(false);
  });

  it("while undefined: not ready, confirm disabled, chip reads Min and is a no-op", () => {
    ctl.stellarMinDeposit = undefined;
    const setAmount = vi.fn();
    const { result } = renderHook(() =>
      useDepositFlow("deposit", 5_000n * 10n ** 7n, setAmount),
    );
    expect(result.current.minDeposit).toBeUndefined();
    expect(result.current.minChipLabel).toBe("Min");
    expect(result.current.isReady).toBe(false);
    expect(result.current.hasBalance).toBeUndefined();
    expect(result.current.meetsMin).toBe(false);
    expect(result.current.step2.disabled).toBe(true);
    act(() => {
      result.current.onQuickAmount(0);
    });
    expect(setAmount).not.toHaveBeenCalled();
  });
});

describe("useDepositFlow — isBelowMinimum keeps a pending claim reachable (BUG-40)", () => {
  const deposit = (status: string) => ({
    type: "Deposit",
    request_id: "42",
    amount: "10000000000",
    status,
    created_at: new Date().toISOString(),
  });
  const pendingClaimDeposit = () => [deposit("PendingClaim")];

  beforeEach(() => {
    vi.clearAllMocks();
    resetCtl();
  });

  describe("EVM (balance 5,000 USDC, minimum 10,000)", () => {
    beforeEach(() => {
      mockXlmState.kind = "evm";
      ctl.evmConnected = true;
      ctl.evmMinDeposit = 10_000_000_000n;
    });

    it("is true with no deposit request", () => {
      ctl.requests = [];
      const { result } = renderHook(() =>
        useDepositFlow("deposit", 0n, vi.fn()),
      );
      expect(result.current.hasBalance).toBe(false);
      expect(result.current.isBelowMinimum).toBe(true);
    });

    it("is false while a deposit awaits its claim", () => {
      ctl.requests = pendingClaimDeposit();
      const { result } = renderHook(() =>
        useDepositFlow("deposit", 0n, vi.fn()),
      );
      expect(result.current.hasBalance).toBe(false);
      expect(result.current.isBelowMinimum).toBe(false);
    });

    it("is false while an in-flight deposit is not yet listed", () => {
      ctl.requests = [];
      ctl.evmDepositInflight = {
        requestId: "9",
        amount: "5000000000",
        txHash: "0xdead",
        createdAt: 1,
      };
      const { result } = renderHook(() =>
        useDepositFlow("deposit", 0n, vi.fn()),
      );
      expect(result.current.isBelowMinimum).toBe(false);
    });

    it("is true again once the deposit is Completed", () => {
      ctl.requests = [deposit("Completed")];
      const { result } = renderHook(() =>
        useDepositFlow("deposit", 0n, vi.fn()),
      );
      expect(result.current.isBelowMinimum).toBe(true);
    });
  });

  describe("Stellar (balance 1,000 USDC, minimum 2,000)", () => {
    beforeEach(() => {
      mockXlmState.kind = "stellar";
      ctl.stellarMinDeposit = 20_000_000_000n;
    });

    it("is true with no deposit request", () => {
      ctl.requests = [];
      const { result } = renderHook(() =>
        useDepositFlow("deposit", 0n, vi.fn()),
      );
      expect(result.current.hasBalance).toBe(false);
      expect(result.current.isBelowMinimum).toBe(true);
    });

    it("is false while a deposit awaits its claim", () => {
      ctl.requests = pendingClaimDeposit();
      const { result } = renderHook(() =>
        useDepositFlow("deposit", 0n, vi.fn()),
      );
      expect(result.current.hasBalance).toBe(false);
      expect(result.current.isBelowMinimum).toBe(false);
    });

    it("is false right after the deposit request succeeds", () => {
      ctl.requests = [];
      ctl.stellarRequestDepositSuccess = true;
      const { result } = renderHook(() =>
        useDepositFlow("deposit", 0n, vi.fn()),
      );
      expect(result.current.isBelowMinimum).toBe(false);
    });
  });
});

describe("useDepositFlow — expired voucher claim retry (#1760)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetCtl();
    mockXlmState.kind = "stellar";
    mockXlmState.xlmBalance = "100";
    mockXlmState.accountExists = true;
    mockStellarDepositVoucherData = { deadline: "1800000000" };
  });

  it("refetches the voucher once and clears the claim error on a deadline-expired claim", () => {
    ctl.stellarClaimError = new Error("HostError: Error(Contract, #4)");

    const { rerender } = renderHook(() =>
      useDepositFlow("deposit", 0n, vi.fn()),
    );

    expect(ctl.voucherInvalidate).toHaveBeenCalledTimes(1);
    expect(ctl.stellarClaimReset).toHaveBeenCalledTimes(1);

    rerender();
    expect(ctl.voucherInvalidate).toHaveBeenCalledTimes(1);
    expect(ctl.stellarClaimReset).toHaveBeenCalledTimes(1);
  });

  it("shows the docs copy and does not retry a second time for the same request", () => {
    ctl.stellarClaimError = new Error("HostError: Error(Contract, #4)");

    const { result, rerender } = renderHook(() =>
      useDepositFlow("deposit", 0n, vi.fn()),
    );
    rerender();

    expect(result.current.step3.state).toBe("error");
    expect(result.current.step3.errorMessage).toBe(
      "The voucher expired or did not match the request. Your app fetches a fresh voucher.",
    );
    expect(ctl.voucherInvalidate).toHaveBeenCalledTimes(1);
  });

  it("does not retry on other contract errors or a bad-signature host error", () => {
    ctl.stellarClaimError = new Error("HostError: Error(Crypto, InvalidInput)");
    const { rerender } = renderHook(() =>
      useDepositFlow("deposit", 0n, vi.fn()),
    );
    ctl.stellarClaimError = new Error("HostError: Error(Contract, #11)");
    rerender();

    expect(ctl.voucherInvalidate).not.toHaveBeenCalled();
    expect(ctl.stellarClaimReset).not.toHaveBeenCalled();
  });
});
