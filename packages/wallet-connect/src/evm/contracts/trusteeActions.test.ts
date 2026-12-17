// spec: docs/frontend/trustee-flows.md#arbitrum-one-cash-actions-2840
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

import { keccak256, stringToHex, type Hex } from "viem";
import { relayEvmRegisterDeal } from "./dealTokenFactory";
import {
  closeEvmLoan,
  drawEvmLoan,
  rolloverEvmLoan,
  updateEvmMutable,
} from "./loanRegistry";
import {
  disburseEvmLoan,
  encodeEvmRepayCalldata,
  repayEvmLoan,
} from "./minter";
import { setEvmAccessManager } from "./write";

const CALLER = "0xabcdef0000000000000000000000000000000001";
const AM = "0x00000000000000000000000000000000000000bb";
const MINTER = "0x00000000000000000000000000000000000000cc";
const REGISTRY = "0x00000000000000000000000000000000000000dd";
const FACTORY = "0x00000000000000000000000000000000000000ee";
const REF = `0x${"ab".repeat(32)}`;
const HASH = `0x${"11".repeat(32)}`;
const CHAIN = 42161;

const selectorOf = (sig: string) => keccak256(stringToHex(sig)).slice(0, 10);

const base = { accessManager: AM, caller: CALLER, chainId: CHAIN };

const ROWS: [string, string, string, () => Promise<{ hash: Hex }>][] = [
  [
    "disburse",
    MINTER,
    "disburse(uint256,uint256,uint64,bytes32)",
    () =>
      disburseEvmLoan({
        ...base,
        minter: MINTER,
        loanId: 4,
        amountRaw: "1000000",
        valueDate: 1_700_000_000,
        refHash: REF,
      }),
  ],
  [
    "draw",
    REGISTRY,
    "drawLoan(string,(bytes32,uint256,uint256,uint256,uint256,uint32,uint64,uint64))",
    () =>
      drawEvmLoan({
        ...base,
        registry: REGISTRY,
        args: {
          metadata_uri: "ipfs://Qm_doc",
          economics: {
            borrower_ref: "AE".repeat(32),
            original_facility_size: "100000000",
            original_senior_tranche: "80000000",
            original_equity_tranche: "20000000",
            original_offtaker_price: "105000000",
            senior_interest_rate: 120000,
            origination_date: 1_700_000_000,
            original_maturity_date: 1_715_000_000,
          },
        },
      }),
  ],
  [
    "close",
    REGISTRY,
    "closeLoan(uint256,uint8)",
    () =>
      closeEvmLoan({
        ...base,
        registry: REGISTRY,
        loanId: 4,
        reason: "ScheduledMaturity",
      }),
  ],
  [
    "lifecycle",
    REGISTRY,
    "updateMutable(uint256,uint8,string)",
    () =>
      updateEvmMutable({
        ...base,
        registry: REGISTRY,
        loanId: 4,
        status: "WatchList",
        metadataUri: "ipfs://Qm_doc",
      }),
  ],
  [
    "rollover",
    REGISTRY,
    "rollover(uint256,uint32,uint64)",
    () =>
      rolloverEvmLoan({
        ...base,
        registry: REGISTRY,
        loanId: 4,
        newRateBps: 1200,
        newMaturity: 1_730_000_000,
      }),
  ],
  [
    "deal token",
    FACTORY,
    "registerDeal(uint256)",
    () =>
      relayEvmRegisterDeal({
        ...base,
        mode: "execute",
        factory: FACTORY,
        loanId: 4,
      }),
  ],
];

const REPAY = {
  loanId: 4,
  repayment: {
    offtaker_received: "105",
    senior_principal_repaid: "80",
    senior_interest: "5",
    equity_distributed: "20",
    mgmt_fee: "0",
    perf_fee: "0",
    oet_alloc: "0",
  },
  valueDate: 1_700_000_000,
  refHash: REF,
  saleId: 0,
};

describe("trustee EVM actions on Arbitrum One (pipeline-contracts@0bbec7b)", () => {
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
    "%s: execute(target, calldata) is signed only after canCall",
    async (_name, target, sig, send) => {
      wagmi.readContract.mockResolvedValue([true, 0]);
      await expect(send()).resolves.toMatchObject({ hash: HASH });
      expect(wagmi.readContract.mock.calls[0]![1]).toMatchObject({
        address: AM,
        functionName: "canCall",
        args: [CALLER, target, selectorOf(sig)],
      });
      const write = wagmi.writeContract.mock.calls[0]![1];
      expect(write).toMatchObject({
        address: AM,
        functionName: "execute",
        value: 0n,
        chainId: CHAIN,
      });
      expect(write.args[0]).toBe(target);
      expect((write.args[1] as string).slice(0, 10)).toBe(selectorOf(sig));
    },
  );

  it.each(ROWS)(
    "%s: a wallet without the role is refused before any signature",
    async (_name, target, _sig, send) => {
      wagmi.readContract.mockResolvedValue([false, 0]);
      await expect(send()).rejects.toThrow(
        `The connected wallet ${CALLER} cannot call this action on ${target}`,
      );
      expect(wagmi.simulateContract).not.toHaveBeenCalled();
      expect(wagmi.writeContract).not.toHaveBeenCalled();
    },
  );

  it.each(ROWS)(
    "%s: a wallet on another chain is refused before any read or signature",
    async (_name, _target, _sig, send) => {
      wagmi.getConnection.mockReturnValue({ address: CALLER, chainId: 1 });
      await expect(send()).rejects.toThrow(/^Wrong network/);
      expect(wagmi.readContract).not.toHaveBeenCalled();
      expect(wagmi.writeContract).not.toHaveBeenCalled();
    },
  );

  it("repay: Minter.repay is sent directly with the 0bbec7b calldata", async () => {
    await expect(
      repayEvmLoan({
        minter: MINTER,
        caller: CALLER,
        chainId: CHAIN,
        ...REPAY,
      }),
    ).resolves.toMatchObject({ hash: HASH });
    const sig =
      "repay(uint256,(uint256,uint256,uint256,uint256,uint256,uint256,uint256),uint64,bytes32,uint256)";
    expect(selectorOf(sig)).toBe("0x87d2050a");
    expect(encodeEvmRepayCalldata(REPAY).slice(0, 10)).toBe(selectorOf(sig));
    expect(wagmi.writeContract.mock.calls[0]![1]).toMatchObject({
      address: MINTER,
      functionName: "repay",
      chainId: CHAIN,
    });
  });

  it("repay: a wallet on another chain is refused before any signature", async () => {
    wagmi.getConnection.mockReturnValue({ address: CALLER, chainId: 1 });
    await expect(
      repayEvmLoan({
        minter: MINTER,
        caller: CALLER,
        chainId: CHAIN,
        ...REPAY,
      }),
    ).rejects.toThrow(/^Wrong network/);
    expect(wagmi.simulateContract).not.toHaveBeenCalled();
    expect(wagmi.writeContract).not.toHaveBeenCalled();
  });
});
