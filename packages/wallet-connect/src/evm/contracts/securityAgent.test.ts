// spec: docs/frontend/trustee-flows.md#arbitrum-one-2839
import { beforeEach, describe, expect, it, vi } from "vitest";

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

import {
  encodeEventTopics,
  toFunctionSelector,
  encodeAbiParameters,
} from "viem";
import {
  callEvmSecurityAgent,
  encodeEvmSecurityAgentCalldata,
  evmSecurityAgentRegistryAbi,
  evmSecurityAgentSelector,
  type EvmSecurityAgentCall,
} from "./securityAgent";
import { accessManagerAbi } from "./accessManager";
import "./testRecorder";
import type { NewSecurityRecordInput } from "../../stellar/contracts/securityRegistry";

const CHAIN = 42161;
const VAULT = "0x00000000000000000000000000000000000000c1";
const AM = "0x00000000000000000000000000000000000000a1";
const REGISTRY = "0x00000000000000000000000000000000000000b1";
const RECORD_NFT = "0x00000000000000000000000000000000000000b2";
const H = "ab".repeat(32);
const TX = `0x${"11".repeat(32)}`;

const RECORD: NewSecurityRecordInput = {
  protection: "WarehousePledge",
  commodity: "Copper",
  unit: "Mt",
  referenceQuantity: "1250.5",
  referenceGrade: "0",
  region: "CL",
  siteHash: H,
  controlKind: "CollateralManager",
  controlReference: "CM-1",
  perfection: "Registration",
  releaseCondition: H,
  docs: [{ kind: "WarehouseReceipt", sha256: H }],
};

const INVENTORY: Array<[EvmSecurityAgentCall, string, string]> = [
  [
    { fn: "register", loanId: 7, lotId: 0, record: RECORD },
    REGISTRY,
    "register(uint256,uint256,(uint8,uint8,uint256,uint256,(uint8,string,string,bytes32,bytes32,(uint8,string),(uint8,bytes32)[])))",
  ],
  [
    { fn: "perfect", recordId: 3, evidenceHash: H },
    REGISTRY,
    "perfect(uint256,bytes32)",
  ],
  [
    { fn: "handover", fromRecordId: 3, toRecordId: 4, evidenceHash: H },
    REGISTRY,
    "handover(uint256,uint256,bytes32)",
  ],
  [{ fn: "attest", recordId: 3 }, REGISTRY, "attest(uint256)"],
  [
    { fn: "add_doc", recordId: 3, kind: "Assay", sha256: H },
    RECORD_NFT,
    "addDoc(uint256,uint8,bytes32)",
  ],
  [
    { fn: "release", recordId: 3, reasonHash: H },
    REGISTRY,
    "release(uint256,bytes32)",
  ],
  [
    { fn: "report_mandate_breach", loanId: 7, evidenceHash: H },
    REGISTRY,
    "reportMandateBreach(uint256,bytes32)",
  ],
  [
    { fn: "start_enforcement", recordId: 3 },
    REGISTRY,
    "startEnforcement(uint256)",
  ],
  [
    { fn: "mark_enforced", recordId: 3, proceedsHash: H },
    REGISTRY,
    "markEnforced(uint256,bytes32)",
  ],
  [
    {
      fn: "record_inspection",
      recordId: 3,
      inspection: {
        inspector: "0x00000000000000000000000000000000000000d1",
        kind: "DraftSurvey",
        inspectedAt: 1_765_000_000,
        region: "CL",
        siteHash: H,
        quantity: "1200",
        grade: "0",
        certificateHash: H,
        certificateNo: "C-1",
      },
    },
    RECORD_NFT,
    "recordInspection(uint256,(address,uint8,uint64,uint256,uint256,bytes32,bytes32,string,string))",
  ],
];

function send(call: EvmSecurityAgentCall) {
  return callEvmSecurityAgent({
    call,
    caller: VAULT,
    chainId: CHAIN,
    accessManager: AM,
    registry: REGISTRY,
    recordNft: RECORD_NFT,
  });
}

describe("Security agent and inspection on Arbitrum One", () => {
  beforeEach(() => {
    localStorage.clear();
    vi.clearAllMocks();
    wagmi.getConnection.mockReturnValue({ address: VAULT, chainId: CHAIN });
    wagmi.readContract.mockResolvedValue([true, 0]);
    wagmi.estimateContractGas.mockResolvedValue(100_000n);
    wagmi.writeContract.mockResolvedValue(TX);
    wagmi.waitForTransactionReceipt.mockResolvedValue({
      status: "success",
      logs: [],
    });
  });

  it.each(INVENTORY)(
    "%o: canCall on the target, then a direct call",
    async (call, target, signature) => {
      const selector = toFunctionSelector(signature);
      expect(encodeEvmSecurityAgentCalldata(call).slice(0, 10)).toBe(selector);

      await send(call);

      expect(wagmi.readContract.mock.calls[0]![1]).toMatchObject({
        address: AM,
        functionName: "canCall",
        args: [VAULT, target, selector],
      });
      const write = wagmi.writeContract.mock.calls[0]![1];
      expect(write).toMatchObject({ address: target, chainId: CHAIN });
      expect(write.account).toBe(VAULT);
    },
  );

  it("uses the selectors listed in the trustee-flows inventory table", () => {
    expect(
      Object.fromEntries(
        INVENTORY.map(([call]) => [call.fn, evmSecurityAgentSelector(call.fn)]),
      ),
    ).toEqual({
      register: "0x900b983d",
      perfect: "0x4ac32d56",
      handover: "0x104ac8bd",
      attest: "0x4af6ffc2",
      add_doc: "0x11797870",
      release: "0xdd20edf9",
      report_mandate_breach: "0xa776f9c8",
      start_enforcement: "0x816a6ba5",
      mark_enforced: "0xb435cbc2",
      record_inspection: "0x0fed76e2",
    });
  });

  it("encodes amounts at 6 decimals", () => {
    const [register] = INVENTORY[0]!;
    expect(encodeEvmSecurityAgentCalldata(register)).toContain(
      1_250_500_000n.toString(16),
    );
    expect(() =>
      encodeEvmSecurityAgentCalldata({
        ...(register as Extract<EvmSecurityAgentCall, { fn: "register" }>),
        record: { ...RECORD, referenceQuantity: "1.1234567" },
      }),
    ).toThrow(/at most 6 decimals/);
  });

  it("refuses a wallet without the role before any signature", async () => {
    wagmi.readContract.mockResolvedValue([false, 0]);
    await expect(send(INVENTORY[1]![0])).rejects.toThrow(
      /cannot call this action.*Connect the vault/,
    );
    expect(wagmi.simulateContract).not.toHaveBeenCalled();
    expect(wagmi.writeContract).not.toHaveBeenCalled();
  });

  describe("a role with an execution delay", () => {
    const [call] = INVENTORY[3]!;
    const OP = `0x${"0f".repeat(32)}` as const;
    function delayed(...readyAts: number[]) {
      wagmi.readContract.mockImplementation(
        async (_cfg: unknown, { functionName }: { functionName: string }) => {
          if (functionName === "canCall") return [false, 3600];
          if (functionName === "hashOperation") return OP;
          return readyAts.length > 1 ? readyAts.shift() : readyAts[0];
        },
      );
    }

    it("schedules the call on the AccessManager when nothing is scheduled", async () => {
      delayed(0);
      wagmi.waitForTransactionReceipt.mockResolvedValue({
        status: "success",
        logs: [
          {
            address: AM,
            topics: encodeEventTopics({
              abi: accessManagerAbi,
              eventName: "OperationScheduled",
              args: { operationId: OP, nonce: 1 },
            }),
            data: encodeAbiParameters(
              [
                { type: "uint48" },
                { type: "address" },
                { type: "address" },
                { type: "bytes" },
              ],
              [1_900_000_000, VAULT, REGISTRY, "0x12345678"],
            ),
          },
        ],
      });
      await expect(send(call)).resolves.toEqual({
        hash: TX,
        id: null,
        readyAt: 1_900_000_000,
      });
      const hashOp = wagmi.readContract.mock.calls.find(
        ([, c]) => c.functionName === "hashOperation",
      )![1];
      expect(hashOp.args).toEqual([
        VAULT,
        REGISTRY,
        encodeEvmSecurityAgentCalldata(call),
      ]);
      expect(wagmi.writeContract).toHaveBeenCalledTimes(1);
      expect(wagmi.writeContract.mock.calls[0]![1]).toMatchObject({
        address: AM,
        functionName: "schedule",
        args: [REGISTRY, encodeEvmSecurityAgentCalldata(call), 0],
      });
    });

    it("throws instead of returning readyAt 0 when the receipt has no OperationScheduled from the AccessManager", async () => {
      delayed(0);
      wagmi.waitForTransactionReceipt.mockResolvedValue({
        status: "success",
        logs: [
          {
            address: REGISTRY,
            topics: encodeEventTopics({
              abi: accessManagerAbi,
              eventName: "OperationScheduled",
              args: { operationId: OP, nonce: 1 },
            }),
            data: encodeAbiParameters(
              [
                { type: "uint48" },
                { type: "address" },
                { type: "address" },
                { type: "bytes" },
              ],
              [1_900_000_000, VAULT, REGISTRY, "0x12345678"],
            ),
          },
        ],
      });
      await expect(send(call)).rejects.toThrow(
        /did not emit OperationScheduled/,
      );
    });

    it("refuses before readyAt without a signature", async () => {
      delayed(Math.floor(Date.now() / 1000) + 600);
      await expect(send(call)).rejects.toThrow(/scheduled.*can be sent from/);
      expect(wagmi.writeContract).not.toHaveBeenCalled();
    });

    it("calls the target directly once ready, never execute", async () => {
      delayed(Math.floor(Date.now() / 1000) - 1);
      await expect(send(call)).resolves.toEqual({ hash: TX, id: null });
      expect(wagmi.writeContract.mock.calls[0]![1]).toMatchObject({
        address: REGISTRY,
        functionName: "attest",
      });
    });
  });

  it("refuses a wallet on the wrong chain", async () => {
    wagmi.getConnection.mockReturnValue({ address: VAULT, chainId: 1 });
    await expect(send(INVENTORY[3]![0])).rejects.toThrow(/Wrong network/);
    expect(wagmi.writeContract).not.toHaveBeenCalled();
  });

  it("returns the new record id from RecordRegistered", async () => {
    wagmi.waitForTransactionReceipt.mockResolvedValue({
      status: "success",
      logs: [
        {
          address: REGISTRY,
          topics: encodeEventTopics({
            abi: evmSecurityAgentRegistryAbi,
            eventName: "RecordRegistered",
            args: { loanId: 7n, recordId: 12n },
          }),
          data: encodeAbiParameters(
            [{ type: "uint256" }, { type: "uint8" }],
            [5n, 1],
          ),
        },
      ],
    });
    await expect(send(INVENTORY[0]![0])).resolves.toEqual({ hash: TX, id: 12 });
  });
});
