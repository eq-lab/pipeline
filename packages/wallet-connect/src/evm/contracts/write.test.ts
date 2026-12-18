// spec: docs/frontend/wallet-flows.md#trustee-evm-contract-client
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const wagmi = vi.hoisted(() => ({
  calls: [] as string[],
  getConnection: vi.fn(),
  switchChain: vi.fn(),
  simulateContract: vi.fn(),
  estimateContractGas: vi.fn(),
  writeContract: vi.fn(),
  waitForTransactionReceipt: vi.fn(),
  getTransaction: vi.fn(),
  readContract: vi.fn(),
  getStorageAt: vi.fn(),
  getBytecode: vi.fn(),
}));

vi.mock("@wagmi/core", () => ({
  getConnection: wagmi.getConnection,
  switchChain: wagmi.switchChain,
  simulateContract: wagmi.simulateContract,
  writeContract: wagmi.writeContract,
  waitForTransactionReceipt: wagmi.waitForTransactionReceipt,
  getTransaction: wagmi.getTransaction,
  readContract: wagmi.readContract,
  getStorageAt: wagmi.getStorageAt,
  getBytecode: wagmi.getBytecode,
  getPublicClient: () => ({ estimateContractGas: wagmi.estimateContractGas }),
}));
vi.mock("../config", () => ({ initEvmWalletConnect: () => ({ id: "cfg" }) }));

import {
  ContractFunctionExecutionError,
  ContractFunctionRevertedError,
  UserRejectedRequestError,
  encodeErrorResult,
  encodeFunctionData,
} from "viem";
import {
  EIP1967_IMPLEMENTATION_SLOT,
  EVM_TX_GAS_CAP,
  readEvmContract,
  readEvmContractCode,
  EvmTxNotRecordedError,
  EvmTxPendingError,
  sendEvmContractCall,
  sendEvmContractCallChecked,
  setEvmAccessManager,
  setEvmTxRecorder,
} from "./write";

const recorder = { record: vi.fn(), reportHash: vi.fn(), abandon: vi.fn() };

const ACCOUNT = "0xAbCdEf0000000000000000000000000000000001";
const TARGET = "0x00000000000000000000000000000000000000aa";
const HASH = `0x${"11".repeat(32)}`;
const RECEIPT = { status: "success", logs: [] };
const abi = [
  {
    type: "function",
    name: "ping",
    stateMutability: "nonpayable",
    inputs: [],
    outputs: [],
  },
] as const;

function params(extra: object = {}) {
  return {
    abi,
    address: TARGET as `0x${string}`,
    functionName: "ping",
    args: [] as readonly unknown[],
    account: ACCOUNT,
    chainId: 560048,
    ...extra,
  };
}

describe("sendEvmContractCall", () => {
  beforeEach(() => {
    localStorage.clear();
    wagmi.calls.length = 0;
    vi.clearAllMocks();
    wagmi.getConnection.mockReturnValue({
      address: ACCOUNT.toLowerCase(),
      chainId: 560048,
    });
    wagmi.switchChain.mockImplementation(async () => {
      wagmi.calls.push("switch");
    });
    wagmi.simulateContract.mockImplementation(async () => {
      wagmi.calls.push("simulate");
    });
    wagmi.estimateContractGas.mockImplementation(async () => {
      wagmi.calls.push("estimate");
      return 100_000n;
    });
    wagmi.writeContract.mockImplementation(async () => {
      wagmi.calls.push("write");
      return HASH;
    });
    wagmi.waitForTransactionReceipt.mockImplementation(async () => {
      wagmi.calls.push("receipt");
      return RECEIPT;
    });
    recorder.record.mockImplementation(async () => {
      wagmi.calls.push("record");
      return { pending: false, recordId: "rec-1" };
    });
    recorder.reportHash.mockResolvedValue({});
    recorder.abandon.mockResolvedValue({});
    setEvmTxRecorder(recorder);
  });

  it("simulates, estimates, records, writes and waits for the receipt in order", async () => {
    const stages: string[] = [];
    const result = await sendEvmContractCall(
      params({ onStageChange: (s: string) => stages.push(s) }),
    );
    expect(result).toEqual({ hash: HASH, receipt: RECEIPT });
    expect(wagmi.calls).toEqual([
      "simulate",
      "estimate",
      "record",
      "write",
      "receipt",
    ]);
    expect(stages).toEqual(["awaiting-signature", "confirming"]);
  });

  it("adds 20 percent to the estimate", async () => {
    await sendEvmContractCall(params());
    expect(wagmi.writeContract.mock.calls[0]![1]).toMatchObject({
      gas: 120_000n,
      chainId: 560048,
      account: ACCOUNT.toLowerCase(),
    });
  });

  it("clamps the gas to the per-transaction cap", async () => {
    wagmi.estimateContractGas.mockResolvedValue(20_000_000n);
    await sendEvmContractCall(params());
    expect(wagmi.writeContract.mock.calls[0]![1].gas).toBe(EVM_TX_GAS_CAP);
  });

  it("refuses a wallet on another chain, naming the address, without switching", async () => {
    wagmi.getConnection.mockReturnValue({
      address: ACCOUNT.toLowerCase(),
      chainId: 1,
    });
    await expect(sendEvmContractCall(params())).rejects.toThrow(
      `Wrong network: the connected wallet ${ACCOUNT.toLowerCase()} is on chain 1`,
    );
    expect(wagmi.switchChain).not.toHaveBeenCalled();
    expect(wagmi.calls).toEqual([]);
  });

  it("records the call before the wallet opens and reports the hash", async () => {
    await sendEvmContractCall(params({ value: 5n }));
    expect(wagmi.calls).toEqual([
      "simulate",
      "estimate",
      "record",
      "write",
      "receipt",
    ]);
    expect(recorder.record).toHaveBeenCalledWith({
      chainId: 560048,
      vault: ACCOUNT.toLowerCase(),
      target: TARGET,
      calldata: encodeFunctionData({ abi, functionName: "ping" }),
      value: "5",
    });
    expect(recorder.reportHash).toHaveBeenCalledWith("rec-1", HASH);
    expect(localStorage.length).toBe(0);
  });

  it("fails closed: no wallet when the API cannot record", async () => {
    recorder.record.mockRejectedValue(new Error("API down"));
    await expect(sendEvmContractCall(params())).rejects.toThrow(
      EvmTxNotRecordedError,
    );
    expect(wagmi.writeContract).not.toHaveBeenCalled();
  });

  it("fails closed: no wallet without a recorder", async () => {
    setEvmTxRecorder(undefined);
    await expect(sendEvmContractCall(params())).rejects.toThrow(
      EvmTxNotRecordedError,
    );
    expect(wagmi.writeContract).not.toHaveBeenCalled();
  });

  it("does not send when the API returns a pending record", async () => {
    recorder.record.mockResolvedValue({ pending: true, recordId: "rec-0" });
    const err = await sendEvmContractCall(params()).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(EvmTxPendingError);
    expect((err as EvmTxPendingError).recordId).toBe("rec-0");
    expect(wagmi.writeContract).not.toHaveBeenCalled();
  });

  it("releases the lock when the wallet rejects, and rethrows", async () => {
    const rejected = new ContractFunctionExecutionError(
      new UserRejectedRequestError(new Error("denied")),
      { abi, functionName: "ping" },
    );
    wagmi.writeContract.mockRejectedValue(rejected);
    await expect(sendEvmContractCall(params())).rejects.toBe(rejected);
    expect(recorder.abandon).toHaveBeenCalledWith("rec-1");
  });

  it("keeps the lock when the wallet error does not prove nothing was sent", async () => {
    wagmi.writeContract.mockRejectedValue(new Error("request timed out"));
    await expect(sendEvmContractCall(params())).rejects.toThrow("timed out");
    expect(recorder.abandon).not.toHaveBeenCalled();
  });

  it("still waits for the receipt when the hash report fails", async () => {
    recorder.reportHash.mockRejectedValue(new Error("API down"));
    await expect(sendEvmContractCall(params())).resolves.toMatchObject({
      hash: HASH,
    });
  });

  describe("AccessManager role check", () => {
    const AM = "0x00000000000000000000000000000000000000bb";
    const amAbi = [
      {
        type: "function",
        name: "execute",
        stateMutability: "payable",
        inputs: [
          { name: "target", type: "address" },
          { name: "data", type: "bytes" },
        ],
        outputs: [{ name: "", type: "uint32" }],
      },
    ] as const;
    const execute = () =>
      params({
        abi: amAbi,
        address: AM,
        functionName: "execute",
        args: [TARGET, "0x1d492b02"],
      });
    afterEach(() => setEvmAccessManager(""));

    it("refuses before any prompt when canCall is false with no delay", async () => {
      setEvmAccessManager(AM);
      wagmi.readContract.mockResolvedValue([false, 0]);
      await expect(sendEvmContractCall(execute())).rejects.toThrow(
        `The connected wallet ${ACCOUNT.toLowerCase()} cannot call this action`,
      );
      expect(wagmi.readContract.mock.calls[0]![1]).toMatchObject({
        functionName: "canCall",
        args: [ACCOUNT.toLowerCase(), TARGET, "0x1d492b02"],
      });
      expect(wagmi.writeContract).not.toHaveBeenCalled();
    });

    it("sends when canCall is immediate", async () => {
      setEvmAccessManager(AM);
      wagmi.readContract.mockResolvedValue([true, 0]);
      await sendEvmContractCall(execute());
      expect(wagmi.writeContract).toHaveBeenCalledTimes(1);
    });
  });

  it("passes the value to the simulation and the write", async () => {
    await sendEvmContractCall(params({ value: 0n }));
    expect(wagmi.simulateContract.mock.calls[0]![1].value).toBe(0n);
    expect(wagmi.writeContract.mock.calls[0]![1].value).toBe(0n);
  });

  it("never writes after a failed simulation", async () => {
    wagmi.simulateContract.mockRejectedValue(new Error("revert"));
    await expect(sendEvmContractCall(params())).rejects.toThrow("revert");
    expect(wagmi.writeContract).not.toHaveBeenCalled();
    expect(wagmi.estimateContractGas).not.toHaveBeenCalled();
  });

  it("throws when the receipt is not a success", async () => {
    wagmi.waitForTransactionReceipt.mockResolvedValue({ status: "reverted" });
    await expect(sendEvmContractCall(params())).rejects.toThrow(
      `transaction reverted: ${HASH}`,
    );
  });

  it("refuses the mock wallet without any RPC call", async () => {
    localStorage.setItem("pipeline.mock.wallet.address", ACCOUNT);
    await expect(sendEvmContractCall(params())).rejects.toThrow(
      "[wallet mock] EVM writes are not mockable; connect a real wallet",
    );
    expect(wagmi.getConnection).not.toHaveBeenCalled();
    expect(wagmi.simulateContract).not.toHaveBeenCalled();
  });

  it("throws before simulation when the connected account differs", async () => {
    wagmi.getConnection.mockReturnValue({
      address: "0x0000000000000000000000000000000000000002",
      chainId: 560048,
    });
    await expect(sendEvmContractCall(params())).rejects.toThrow(
      "The connected EVM wallet changed. Reconnect 0xAbCd…0001.",
    );
    expect(wagmi.simulateContract).not.toHaveBeenCalled();
  });

  it("throws when no wallet is connected", async () => {
    wagmi.getConnection.mockReturnValue({ address: undefined, chainId: 1 });
    await expect(sendEvmContractCall(params())).rejects.toThrow(
      "EVM wallet not connected.",
    );
  });
});

describe("readEvmContract", () => {
  it("reads through the memoised config", async () => {
    wagmi.readContract.mockResolvedValue(true);
    const value = await readEvmContract({
      abi,
      address: TARGET as `0x${string}`,
      functionName: "ping",
    });
    expect(value).toBe(true);
    expect(wagmi.readContract.mock.calls[0]![0]).toEqual({ id: "cfg" });
    expect(wagmi.readContract.mock.calls[0]![1]).toMatchObject({
      address: TARGET,
      functionName: "ping",
      args: [],
    });
    expect(wagmi.readContract.mock.calls[0]![1]).not.toHaveProperty(
      "blockNumber",
    );
  });

  it("pins the read to a block when asked", async () => {
    wagmi.readContract.mockResolvedValue(true);
    await readEvmContract({
      abi,
      address: TARGET as `0x${string}`,
      functionName: "ping",
      blockNumber: 99n,
    });
    expect(wagmi.readContract.mock.calls.at(-1)![1]).toMatchObject({
      blockNumber: 99n,
    });
  });
});

const errorAbi = [{ type: "error", name: "Boom", inputs: [] }] as const;

function revertError() {
  return new ContractFunctionExecutionError(
    new ContractFunctionRevertedError({
      abi: errorAbi,
      data: encodeErrorResult({ abi: errorAbi, errorName: "Boom" }),
      functionName: "ping",
    }),
    { abi, functionName: "ping", args: [] },
  );
}

describe("sendEvmContractCallChecked", () => {
  beforeEach(() => {
    localStorage.clear();
    vi.clearAllMocks();
    wagmi.getConnection.mockReturnValue({
      address: ACCOUNT.toLowerCase(),
      chainId: 560048,
    });
    wagmi.simulateContract.mockResolvedValue(undefined);
    wagmi.estimateContractGas.mockResolvedValue(100_000n);
    wagmi.writeContract.mockResolvedValue(HASH);
    wagmi.waitForTransactionReceipt.mockResolvedValue(RECEIPT);
  });

  it("wraps a revert before the prompt as a labelled simulation error", async () => {
    const err = revertError();
    wagmi.simulateContract.mockRejectedValue(err);
    const run = sendEvmContractCallChecked("pingEvm", params());
    await expect(run).rejects.toThrow(/^pingEvm: simulation error: /);
    await expect(run).rejects.toThrow(/Boom/);
    await expect(run).rejects.toThrow(err.message);
    expect(wagmi.writeContract).not.toHaveBeenCalled();
  });

  it("passes a revert after the prompt through unchanged", async () => {
    const err = revertError();
    wagmi.writeContract.mockRejectedValue(err);
    await expect(sendEvmContractCallChecked("pingEvm", params())).rejects.toBe(
      err,
    );
  });

  it("passes a wallet rejection through unchanged", async () => {
    const err = new UserRejectedRequestError(new Error("denied"));
    wagmi.writeContract.mockRejectedValue(err);
    await expect(sendEvmContractCallChecked("pingEvm", params())).rejects.toBe(
      err,
    );
  });

  it("passes a non-revert error before the prompt through unchanged", async () => {
    const err = new Error("rpc down");
    wagmi.simulateContract.mockRejectedValue(err);
    await expect(sendEvmContractCallChecked("pingEvm", params())).rejects.toBe(
      err,
    );
  });

  it("forwards the stages and returns the hash and receipt", async () => {
    const stages: string[] = [];
    const result = await sendEvmContractCallChecked(
      "pingEvm",
      params({ onStageChange: (s: string) => stages.push(s) }),
    );
    expect(stages).toEqual(["awaiting-signature", "confirming"]);
    expect(result).toEqual({ hash: HASH, receipt: RECEIPT });
  });
});

describe("readEvmContractCode", () => {
  const IMPLEMENTATION = "0x502ff7b573acf4efd69414a25c45fe18c839a683";

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("reads the EIP-1967 implementation when the slot is set", async () => {
    wagmi.getStorageAt.mockResolvedValue(
      `0x${"0".repeat(24)}${IMPLEMENTATION.slice(2)}`,
    );
    wagmi.getBytecode.mockResolvedValue("0x6080");
    await expect(readEvmContractCode(TARGET)).resolves.toBe("0x6080");
    expect(wagmi.getStorageAt.mock.calls[0]![1]).toEqual({
      address: TARGET,
      slot: EIP1967_IMPLEMENTATION_SLOT,
    });
    expect(wagmi.getBytecode.mock.calls[0]![1]).toEqual({
      address: IMPLEMENTATION,
    });
  });

  it("reads the address itself when the slot is zero", async () => {
    wagmi.getStorageAt.mockResolvedValue(`0x${"0".repeat(64)}`);
    wagmi.getBytecode.mockResolvedValue("0x6080");
    await readEvmContractCode(TARGET);
    expect(wagmi.getBytecode.mock.calls[0]![1]).toEqual({ address: TARGET });
  });

  it("throws on missing or empty code", async () => {
    wagmi.getStorageAt.mockResolvedValue(undefined);
    wagmi.getBytecode.mockResolvedValue(undefined);
    await expect(readEvmContractCode(TARGET)).rejects.toThrow(
      `no code at ${TARGET}`,
    );
    wagmi.getBytecode.mockResolvedValue("0x");
    await expect(readEvmContractCode(TARGET)).rejects.toThrow("no code at");
  });
});
