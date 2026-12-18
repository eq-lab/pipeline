// spec: docs/frontend/trustee-flows.md#arbitrum-one-risk-council-inventory-2838
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const wagmi = vi.hoisted(() => ({
  getConnection: vi.fn(),
  simulateContract: vi.fn(),
  estimateContractGas: vi.fn(),
  writeContract: vi.fn(),
  waitForTransactionReceipt: vi.fn(),
  readContract: vi.fn(),
}));

vi.mock("@wagmi/core", () => ({
  getConnection: wagmi.getConnection,
  simulateContract: wagmi.simulateContract,
  writeContract: wagmi.writeContract,
  waitForTransactionReceipt: wagmi.waitForTransactionReceipt,
  readContract: wagmi.readContract,
  getStorageAt: vi.fn(),
  getBytecode: vi.fn(),
  getPublicClient: () => ({ estimateContractGas: wagmi.estimateContractGas }),
}));
vi.mock("../config", () => ({ initEvmWalletConnect: () => ({ id: "cfg" }) }));

import type {
  RelayMode,
  RelayResult,
} from "../../stellar/contracts/accessManager";
import type { RiskCouncilCall } from "../../stellar/contracts/riskCouncil";
import type { SecurityRegistryCall } from "../../stellar/contracts/securityRegistry";
import { relayEvmRegisterDeal } from "./dealTokenFactory";
import { relayEvmReverseRepay } from "./minter";
import { relayEvmRiskCouncil } from "./riskCouncil";
import { relayEvmSecurityRegistry } from "./securityRegistry";
import { setEvmAccessManager } from "./write";
import "./testRecorder";

const CALLER = "0xabcdef0000000000000000000000000000000001";
const AM = "0x00000000000000000000000000000000000000bb";
const MINTER = "0x00000000000000000000000000000000000000cc";
const REGISTRY = "0x00000000000000000000000000000000000000dd";
const FACTORY = "0x00000000000000000000000000000000000000ee";
const SECURITY = "0x00000000000000000000000000000000000000a1";
const NFT = "0x00000000000000000000000000000000000000a2";
const INSPECTOR = "0x00000000000000000000000000000000000000e1";
const HEX = "ab".repeat(32);
const HASH = `0x${"11".repeat(32)}`;
const CHAIN = 42161;

const base = { accessManager: AM, caller: CALLER, chainId: CHAIN };

const council = (call: RiskCouncilCall) => (mode: RelayMode) =>
  relayEvmRiskCouncil({ ...base, mode, registry: REGISTRY, call });

const security = (call: SecurityRegistryCall) => (mode: RelayMode) =>
  relayEvmSecurityRegistry({
    ...base,
    mode,
    registry: SECURITY,
    recordNft: NFT,
    call,
  });

const TERMS = {
  advanceRatioBps: 7000,
  marginCallRatioBps: 8000,
  defaultRatioBps: 9000,
  curePeriod: 86400,
  priceStaleAfter: "172800",
  paymentTerm: "Da" as const,
  gracePeriod: 604800,
  defaultRate: 120000,
  originatorFeeRate: 10000,
  attestationInterval: 2592000,
  inspectionInterval: 7776000,
  toleranceBps: 500,
  gradeToleranceBps: 200,
};

const ROWS: [
  string,
  string,
  string,
  (mode: RelayMode) => Promise<RelayResult>,
][] = [
  [
    "escalate setDefault",
    REGISTRY,
    "0xe0da6b66",
    council({ fn: "set_default", loanId: 4 }),
  ],
  [
    "writedown cure",
    REGISTRY,
    "0xb7e5262a",
    council({ fn: "cure", loanId: 4 }),
  ],
  [
    "reterm amendEconomics",
    REGISTRY,
    "0x00b14774",
    council({
      fn: "amend_economics",
      loanId: 4,
      rateBps: 1450,
      maturity: 1_800_000_000,
    }),
  ],
  [
    "reterm adjustInterest",
    REGISTRY,
    "0x6d10dec4",
    council({
      fn: "adjust_interest",
      loanId: 4,
      delta: "-5000000",
      reasonHash: HEX,
    }),
  ],
  [
    "writedown writeDown",
    REGISTRY,
    "0x5bd45aa1",
    council({ fn: "write_down", loanId: 4, amount: "1000000" }),
  ],
  [
    "writedown closeDefaulted",
    REGISTRY,
    "0x7892936e",
    council({ fn: "close_defaulted", loanId: 4, reason: "OtherWriteDown" }),
  ],
  [
    "security setTerms",
    SECURITY,
    "0x45f225f5",
    security({ fn: "set_terms", loanId: 4, terms: TERMS }),
  ],
  [
    "security resolveFlag",
    SECURITY,
    "0xa74e813c",
    security({
      fn: "resolve_flag",
      recordId: 2,
      inspectionId: 3,
      outcome: "Accepted",
      reasonHash: HEX,
    }),
  ],
  [
    "security releaseWithConsent",
    SECURITY,
    "0x115f901f",
    security({ fn: "release_with_consent", recordId: 2, consentHash: HEX }),
  ],
  [
    "inspectors setInspectors",
    NFT,
    "0xa84489a4",
    security({ fn: "set_inspectors", inspectors: [INSPECTOR] }),
  ],
  [
    "reversal reverseRepay",
    MINTER,
    "0x0cff7536",
    (mode) =>
      relayEvmReverseRepay({
        ...base,
        mode,
        minter: MINTER,
        loanId: 4,
        repaymentId: 1,
        refHash: `0x${HEX}`,
      }),
  ],
  [
    "debt token registerDeal",
    FACTORY,
    "0x19da0d36",
    (mode) =>
      relayEvmRegisterDeal({ ...base, mode, factory: FACTORY, loanId: 4 }),
  ],
];

describe("Risk Council actions on Arbitrum One (#2838, pipeline-contracts@0bbec7b)", () => {
  beforeEach(() => {
    localStorage.clear();
    vi.clearAllMocks();
    setEvmAccessManager(AM);
    wagmi.getConnection.mockReturnValue({ address: CALLER, chainId: CHAIN });
    wagmi.simulateContract.mockResolvedValue({});
    wagmi.estimateContractGas.mockResolvedValue(100_000n);
    wagmi.writeContract.mockResolvedValue(HASH);
    wagmi.waitForTransactionReceipt.mockResolvedValue({
      status: "success",
      logs: [],
    });
  });
  afterEach(() => setEvmAccessManager(""));

  it.each(ROWS)(
    "%s: a delayed vault schedules, then executes, the same calldata after canCall",
    async (_name, target, selector, send) => {
      wagmi.readContract.mockResolvedValue([false, 86_400]);
      await send("schedule");
      await send("execute");
      const [schedule, execute] = wagmi.writeContract.mock.calls.map(
        (c) => c[1],
      );
      expect(wagmi.readContract.mock.calls[0]![1]).toMatchObject({
        address: AM,
        functionName: "canCall",
        args: [CALLER, target, selector],
      });
      expect(schedule).toMatchObject({
        address: AM,
        functionName: "schedule",
        chainId: CHAIN,
      });
      expect(schedule.args[0]).toBe(target);
      expect(String(schedule.args[1]).slice(0, 10)).toBe(selector);
      expect(schedule.args[2]).toBe(0);
      expect(execute).toMatchObject({
        address: AM,
        functionName: "execute",
        value: 0n,
        args: [target, schedule.args[1]],
      });
    },
  );

  it.each(ROWS)(
    "%s: a vault without the role is refused before any signature",
    async (_name, _target, _selector, send) => {
      wagmi.readContract.mockResolvedValue([false, 0]);
      await expect(send("schedule")).rejects.toThrow(/cannot call this action/);
      await expect(send("execute")).rejects.toThrow(/cannot call this action/);
      expect(wagmi.simulateContract).not.toHaveBeenCalled();
      expect(wagmi.writeContract).not.toHaveBeenCalled();
    },
  );

  it.each(ROWS)(
    "%s: a wallet on another chain is refused before any read or signature",
    async (_name, _target, _selector, send) => {
      wagmi.getConnection.mockReturnValue({ address: CALLER, chainId: 1 });
      await expect(send("schedule")).rejects.toThrow(/^Wrong network/);
      expect(wagmi.readContract).not.toHaveBeenCalled();
      expect(wagmi.writeContract).not.toHaveBeenCalled();
    },
  );
});
