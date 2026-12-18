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

import { decodeFunctionData, keccak256, stringToHex } from "viem";
import {
  encodeEvmMinterCashCalldata,
  evmMinterCashSelector,
  executeEvmMinterCash,
  minterCashAbi,
  type EvmMinterCashCall,
} from "./minter";
import { setEvmAccessManager } from "./write";
import "./testRecorder";

const CALLER = "0xabcdef0000000000000000000000000000000001";
const AM = "0x00000000000000000000000000000000000000bb";
const MINTER = "0x00000000000000000000000000000000000000cc";
const LP = "0x00000000000000000000000000000000000000dd";
const REF = `0x${"ab".repeat(32)}`;
const HASH = `0x${"11".repeat(32)}`;
const CHAIN = 42161;

const ROWS: [EvmMinterCashCall, string, unknown[]][] = [
  [
    {
      fn: "recordWireIn",
      receiver: LP,
      amountRaw: "5000000",
      valueDate: 1_700_000_000,
      refHash: REF,
    },
    "recordWireIn(address,uint256,uint64,bytes32)",
    [LP, 5_000_000n, 1_700_000_000n, REF],
  ],
  [
    { fn: "assignWireIn", id: 3, receiver: LP },
    "assignWireIn(uint256,address)",
    [3n, LP],
  ],
  [
    { fn: "returnWireIn", id: 3, refHash: REF },
    "returnWireIn(uint256,bytes32)",
    [3n, REF],
  ],
  [
    {
      fn: "settleWireOut",
      id: 7,
      amountRaw: "100",
      valueDate: 1_700_000_000,
      refHash: REF,
    },
    "settleWireOut(uint256,uint256,uint64,bytes32)",
    [7n, 100n, 1_700_000_000n, REF],
  ],
  [{ fn: "cancelWireOut", id: 7 }, "cancelWireOut(uint256)", [7n]],
  [
    { fn: "openRamp", direction: "BankToUsdc", amountRaw: "9", refHash: REF },
    "openRamp(uint8,uint256,bytes32)",
    [1, 9n, REF],
  ],
  [
    { fn: "closeRamp", id: 2, receivedRaw: "0", refHash: REF },
    "closeRamp(uint256,uint256,bytes32)",
    [2n, 0n, REF],
  ],
  [
    {
      fn: "recordExpense",
      deltaRaw: "12",
      valueDate: 1_700_000_000,
      refHash: REF,
    },
    "recordExpense(uint256,uint64,bytes32)",
    [12n, 1_700_000_000n, REF],
  ],
];

const selectorOf = (sig: string) => keccak256(stringToHex(sig)).slice(0, 10);

describe("EVM Minter cash calls (pipeline-contracts@0bbec7b)", () => {
  it.each(ROWS)("encodes %o as %s", (call, sig, args) => {
    const data = encodeEvmMinterCashCalldata(call);
    expect(data.slice(0, 10)).toBe(selectorOf(sig));
    expect(evmMinterCashSelector(call.fn)).toBe(selectorOf(sig));
    const decoded = decodeFunctionData({ abi: minterCashAbi, data });
    expect(decoded.functionName).toBe(call.fn);
    expect(
      (decoded.args as readonly unknown[]).map((a) =>
        typeof a === "string" ? a.toLowerCase() : a,
      ),
    ).toEqual(args);
  });

  it("rejects invalid input before any RPC call", () => {
    expect(() =>
      encodeEvmMinterCashCalldata({
        fn: "settleWireOut",
        id: 1,
        amountRaw: "0",
        valueDate: 1,
        refHash: REF,
      }),
    ).toThrow(/invalid amountRaw 0/);
    expect(() =>
      encodeEvmMinterCashCalldata({
        fn: "returnWireIn",
        id: 1,
        refHash: `0x${"0".repeat(64)}`,
      }),
    ).toThrow(/zero hash/);
    expect(() =>
      encodeEvmMinterCashCalldata({
        fn: "openRamp",
        direction: "Sideways" as never,
        amountRaw: "1",
        refHash: REF,
      }),
    ).toThrow(/invalid direction/);
  });

  describe("executeEvmMinterCash", () => {
    const send = (call: EvmMinterCashCall) =>
      executeEvmMinterCash({
        accessManager: AM,
        minter: MINTER,
        caller: CALLER,
        chainId: CHAIN,
        call,
      });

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
      "signs AccessManager.execute(minter, calldata) for %o after canCall",
      async (call, sig) => {
        wagmi.readContract.mockResolvedValue([true, 0]);
        await expect(send(call)).resolves.toEqual({ hash: HASH });
        expect(wagmi.readContract.mock.calls[0]![1]).toMatchObject({
          address: AM,
          functionName: "canCall",
          args: [CALLER, MINTER, selectorOf(sig)],
        });
        expect(wagmi.writeContract.mock.calls[0]![1]).toMatchObject({
          address: AM,
          functionName: "execute",
          args: [MINTER, encodeEvmMinterCashCalldata(call)],
          value: 0n,
          chainId: CHAIN,
        });
      },
    );

    it("refuses a wallet without the role before any signature", async () => {
      wagmi.readContract.mockResolvedValue([false, 0]);
      await expect(send(ROWS[0]![0])).rejects.toThrow(
        `The connected wallet ${CALLER} cannot call this action on ${MINTER}`,
      );
      expect(wagmi.simulateContract).not.toHaveBeenCalled();
      expect(wagmi.writeContract).not.toHaveBeenCalled();
    });

    it("refuses a wallet on another chain before any read or signature", async () => {
      wagmi.getConnection.mockReturnValue({ address: CALLER, chainId: 1 });
      await expect(send(ROWS[4]![0])).rejects.toThrow(/^Wrong network/);
      expect(wagmi.readContract).not.toHaveBeenCalled();
      expect(wagmi.writeContract).not.toHaveBeenCalled();
    });
  });
});
