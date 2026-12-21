// spec: docs/frontend/trustee-flows.md#arbitrum-one-2839
import {
  encodeFunctionData,
  parseEventLogs,
  toFunctionSelector,
  type Abi,
  type AbiFunction,
  type Address,
  type Hex,
} from "viem";
import type { RelayStage } from "../../stellar/contracts/accessManager";
import {
  INSPECTION_KINDS,
  SECURITY_CONTROL_KINDS,
  SECURITY_DOC_KINDS,
  SECURITY_PERFECTIONS,
  SECURITY_PROTECTIONS,
  SECURITY_UNITS,
  type NewInspectionInput,
  type NewSecurityRecordInput,
  type SecurityAgentCall,
} from "../../stellar/contracts/securityRegistry";
import {
  accessManagerAbi,
  readEvmCanCall,
  readEvmOperationSchedule,
  relayEvm,
} from "./accessManager";
import { requireAddress } from "./args";
import { evmSecurityErrorAbi } from "./securityRegistry";
import { sendEvmContractCall } from "./write";

const docTuple = {
  name: "docs",
  type: "tuple[]",
  components: [
    { name: "kind", type: "uint8" },
    { name: "hash", type: "bytes32" },
  ],
} as const;

export const evmSecurityAgentRegistryAbi = [
  {
    type: "function",
    name: "register",
    inputs: [
      { name: "loanId", type: "uint256" },
      { name: "lotId", type: "uint256" },
      {
        name: "newRecord",
        type: "tuple",
        components: [
          { name: "protection", type: "uint8" },
          { name: "unit", type: "uint8" },
          { name: "referenceQuantity", type: "uint256" },
          { name: "referenceGrade", type: "uint256" },
          {
            name: "details",
            type: "tuple",
            components: [
              { name: "perfection", type: "uint8" },
              { name: "commodity", type: "string" },
              { name: "region", type: "string" },
              { name: "siteHash", type: "bytes32" },
              { name: "releaseCondition", type: "bytes32" },
              {
                name: "control",
                type: "tuple",
                components: [
                  { name: "kind", type: "uint8" },
                  { name: "ref", type: "string" },
                ],
              },
              docTuple,
            ],
          },
        ],
      },
    ],
    outputs: [{ name: "recordId", type: "uint256" }],
    stateMutability: "nonpayable",
  },
  {
    type: "function",
    name: "perfect",
    inputs: [
      { name: "recordId", type: "uint256" },
      { name: "evidenceHash", type: "bytes32" },
    ],
    outputs: [],
    stateMutability: "nonpayable",
  },
  {
    type: "function",
    name: "handover",
    inputs: [
      { name: "fromRecordId", type: "uint256" },
      { name: "toRecordId", type: "uint256" },
      { name: "evidenceHash", type: "bytes32" },
    ],
    outputs: [],
    stateMutability: "nonpayable",
  },
  {
    type: "function",
    name: "attest",
    inputs: [{ name: "recordId", type: "uint256" }],
    outputs: [],
    stateMutability: "nonpayable",
  },
  {
    type: "function",
    name: "release",
    inputs: [
      { name: "recordId", type: "uint256" },
      { name: "reasonHash", type: "bytes32" },
    ],
    outputs: [],
    stateMutability: "nonpayable",
  },
  {
    type: "function",
    name: "reportMandateBreach",
    inputs: [
      { name: "loanId", type: "uint256" },
      { name: "evidenceHash", type: "bytes32" },
    ],
    outputs: [],
    stateMutability: "nonpayable",
  },
  {
    type: "function",
    name: "startEnforcement",
    inputs: [{ name: "recordId", type: "uint256" }],
    outputs: [],
    stateMutability: "nonpayable",
  },
  {
    type: "function",
    name: "markEnforced",
    inputs: [
      { name: "recordId", type: "uint256" },
      { name: "proceedsHash", type: "bytes32" },
    ],
    outputs: [],
    stateMutability: "nonpayable",
  },
  {
    type: "event",
    name: "RecordRegistered",
    inputs: [
      { name: "loanId", type: "uint256", indexed: true },
      { name: "recordId", type: "uint256", indexed: true },
      { name: "lotId", type: "uint256", indexed: false },
      { name: "protection", type: "uint8", indexed: false },
    ],
  },
  { type: "error", name: "SecurityRegistryFlagChanged", inputs: [] },
  { type: "error", name: "SecurityRegistryLotEnforcementStarted", inputs: [] },
  { type: "error", name: "SecurityRegistryNotUsdRecord", inputs: [] },
] as const;

export const evmSecurityAgentRecordNftAbi = [
  {
    type: "function",
    name: "addDoc",
    inputs: [
      { name: "recordId", type: "uint256" },
      { name: "kind", type: "uint8" },
      { name: "hash", type: "bytes32" },
    ],
    outputs: [],
    stateMutability: "nonpayable",
  },
  {
    type: "function",
    name: "recordInspection",
    inputs: [
      { name: "recordId", type: "uint256" },
      {
        name: "newInspection",
        type: "tuple",
        components: [
          { name: "inspector", type: "address" },
          { name: "kind", type: "uint8" },
          { name: "inspectedAt", type: "uint64" },
          { name: "quantity", type: "uint256" },
          { name: "grade", type: "uint256" },
          { name: "siteHash", type: "bytes32" },
          { name: "certificateHash", type: "bytes32" },
          { name: "region", type: "string" },
          { name: "certificateNo", type: "string" },
        ],
      },
    ],
    outputs: [{ name: "inspectionId", type: "uint256" }],
    stateMutability: "nonpayable",
  },
  {
    type: "event",
    name: "InspectionRecorded",
    inputs: [
      { name: "loanId", type: "uint256", indexed: true },
      { name: "recordId", type: "uint256", indexed: true },
      { name: "inspectionId", type: "uint256", indexed: true },
      { name: "lotId", type: "uint256", indexed: false },
      { name: "inspector", type: "address", indexed: false },
      { name: "kind", type: "uint8", indexed: false },
      { name: "varianceReferenceBps", type: "int32", indexed: false },
      { name: "variancePreviousBps", type: "int32", indexed: false },
      { name: "varianceGradeBps", type: "int32", indexed: false },
      { name: "outOfTolerance", type: "bool", indexed: false },
    ],
  },
] as const;

export type EvmSecurityAgentCall =
  | SecurityAgentCall
  | {
      fn: "record_inspection";
      recordId: number;
      inspection: NewInspectionInput;
    };

export type EvmSecurityAgentFn = EvmSecurityAgentCall["fn"];

export const EVM_SECURITY_AGENT_FUNCTIONS: Readonly<
  Record<EvmSecurityAgentFn, { target: "registry" | "recordNft"; name: string }>
> = {
  register: { target: "registry", name: "register" },
  perfect: { target: "registry", name: "perfect" },
  handover: { target: "registry", name: "handover" },
  attest: { target: "registry", name: "attest" },
  add_doc: { target: "recordNft", name: "addDoc" },
  release: { target: "registry", name: "release" },
  report_mandate_breach: { target: "registry", name: "reportMandateBreach" },
  start_enforcement: { target: "registry", name: "startEnforcement" },
  mark_enforced: { target: "registry", name: "markEnforced" },
  record_inspection: { target: "recordNft", name: "recordInspection" },
};

export const EVM_SECURITY_AMOUNT_DECIMALS = 6;

const HEX32 = /^[0-9a-f]{64}$/;

function fail(what: string, value: unknown): never {
  throw new Error(`encodeEvmSecurityAgentCalldata: invalid ${what} ${value}`);
}

function id(value: number, what: string): bigint {
  if (!Number.isSafeInteger(value) || value < 0) fail(what, value);
  return BigInt(value);
}

function hash(value: string, what: string): Hex {
  if (!HEX32.test(value)) fail(what, value);
  return `0x${value}`;
}

function ordinal<T extends string>(
  value: T,
  allowed: readonly T[],
  what: string,
): number {
  const index = allowed.indexOf(value);
  if (index < 0) fail(what, value);
  return index;
}

function amount(text: string, what: string): bigint {
  const match = /^(\d+)(?:\.(\d{1,6}))?$/.exec(text);
  if (!match) fail(`${what} (at most 6 decimals)`, text);
  return BigInt(`${match[1]}${(match[2] ?? "").padEnd(6, "0")}`);
}

function u64(value: number | string, what: string): bigint {
  const text = String(value);
  if (!/^\d+$/.test(text) || BigInt(text) >= 2n ** 64n) fail(what, value);
  return BigInt(text);
}

function newRecord(r: NewSecurityRecordInput) {
  return {
    protection: ordinal(r.protection, SECURITY_PROTECTIONS, "protection"),
    unit: ordinal(r.unit, SECURITY_UNITS, "unit"),
    referenceQuantity: amount(r.referenceQuantity, "referenceQuantity"),
    referenceGrade: amount(r.referenceGrade, "referenceGrade"),
    details: {
      perfection: ordinal(r.perfection, SECURITY_PERFECTIONS, "perfection"),
      commodity: r.commodity,
      region: r.region,
      siteHash: hash(r.siteHash, "siteHash"),
      releaseCondition: hash(r.releaseCondition, "releaseCondition"),
      control: {
        kind: ordinal(r.controlKind, SECURITY_CONTROL_KINDS, "controlKind"),
        ref: r.controlReference,
      },
      docs: r.docs.map((d) => ({
        kind: ordinal(d.kind, SECURITY_DOC_KINDS, "doc kind"),
        hash: hash(d.sha256, "sha256"),
      })),
    },
  };
}

function newInspection(i: NewInspectionInput) {
  requireAddress("encodeEvmSecurityAgentCalldata", "inspector", i.inspector);
  return {
    inspector: i.inspector as Address,
    kind: ordinal(i.kind, INSPECTION_KINDS, "kind"),
    inspectedAt: u64(i.inspectedAt, "inspectedAt"),
    quantity: amount(i.quantity, "quantity"),
    grade: amount(i.grade, "grade"),
    siteHash: hash(i.siteHash, "siteHash"),
    certificateHash: hash(i.certificateHash, "certificateHash"),
    region: i.region,
    certificateNo: i.certificateNo,
  };
}

function args(call: EvmSecurityAgentCall): readonly unknown[] {
  switch (call.fn) {
    case "register":
      return [
        id(call.loanId, "loanId"),
        id(call.lotId, "lotId"),
        newRecord(call.record),
      ];
    case "perfect":
      return [
        id(call.recordId, "recordId"),
        hash(call.evidenceHash, "evidenceHash"),
      ];
    case "handover":
      return [
        id(call.fromRecordId, "fromRecordId"),
        id(call.toRecordId, "toRecordId"),
        hash(call.evidenceHash, "evidenceHash"),
      ];
    case "attest":
    case "start_enforcement":
      return [id(call.recordId, "recordId")];
    case "add_doc":
      return [
        id(call.recordId, "recordId"),
        ordinal(call.kind, SECURITY_DOC_KINDS, "doc kind"),
        hash(call.sha256, "sha256"),
      ];
    case "release":
      return [
        id(call.recordId, "recordId"),
        hash(call.reasonHash, "reasonHash"),
      ];
    case "report_mandate_breach":
      return [
        id(call.loanId, "loanId"),
        hash(call.evidenceHash, "evidenceHash"),
      ];
    case "mark_enforced":
      return [
        id(call.recordId, "recordId"),
        hash(call.proceedsHash, "proceedsHash"),
      ];
    case "record_inspection":
      return [id(call.recordId, "recordId"), newInspection(call.inspection)];
    default:
      throw new Error("encodeEvmSecurityAgentCalldata: unknown function");
  }
}

function abiFor(fn: EvmSecurityAgentFn): Abi {
  return EVM_SECURITY_AGENT_FUNCTIONS[fn].target === "registry"
    ? evmSecurityAgentRegistryAbi
    : evmSecurityAgentRecordNftAbi;
}

export function evmSecurityAgentSelector(fn: EvmSecurityAgentFn): Hex {
  const name = EVM_SECURITY_AGENT_FUNCTIONS[fn].name;
  const item = abiFor(fn).find(
    (e): e is AbiFunction => e.type === "function" && e.name === name,
  );
  if (!item)
    throw new Error(`evmSecurityAgentSelector: unknown function ${fn}`);
  return toFunctionSelector(item);
}

export function encodeEvmSecurityAgentCalldata(
  call: EvmSecurityAgentCall,
): Hex {
  return encodeFunctionData({
    abi: abiFor(call.fn),
    functionName: EVM_SECURITY_AGENT_FUNCTIONS[call.fn].name,
    args: args(call),
  } as never);
}

export interface EvmSecurityAgentAddresses {
  accessManager: string;
  registry: string;
  recordNft: string;
}

export function evmSecurityAgentTarget(
  fn: EvmSecurityAgentFn,
  { registry, recordNft }: EvmSecurityAgentAddresses,
): string {
  return EVM_SECURITY_AGENT_FUNCTIONS[fn].target === "registry"
    ? registry
    : recordNft;
}

export function readEvmSecurityAgentAccess(
  fn: EvmSecurityAgentFn,
  caller: string,
  addresses: EvmSecurityAgentAddresses,
) {
  return readEvmCanCall({
    accessManager: addresses.accessManager,
    caller,
    target: evmSecurityAgentTarget(fn, addresses),
    selector: evmSecurityAgentSelector(fn),
  });
}

export interface CallEvmSecurityAgentParams extends EvmSecurityAgentAddresses {
  call: EvmSecurityAgentCall;
  caller: string;
  chainId: number;
  onStageChange?: (stage: RelayStage) => void;
}

export async function callEvmSecurityAgent({
  call,
  caller,
  chainId,
  onStageChange,
  ...addresses
}: CallEvmSecurityAgentParams): Promise<{
  hash: string;
  id: number | null;
  /** Set when the call was scheduled instead of sent: when it can be sent. */
  readyAt?: number;
}> {
  const target = evmSecurityAgentTarget(call.fn, addresses);
  requireAddress("callEvmSecurityAgent", "target", target);
  const callArgs = args(call);
  const { immediate, delay } = await readEvmSecurityAgentAccess(
    call.fn,
    caller,
    addresses,
  );
  if (!immediate && delay === 0) {
    throw new Error(
      `The connected wallet ${caller} cannot call this action on ${target}. Connect the vault that holds its role.`,
    );
  }
  if (!immediate) {
    // A delayed role schedules on the AccessManager, then the vault calls the
    // target itself once ready (the target consumes the schedule); never
    // `execute`, since attest stores msg.sender and recordInspection refuses a relay.
    // shortcut: the pending operation is found again only by submitting the same inputs; no list of scheduled Security agent operations. Upgrade if delayed roles are used in practice.
    const schedule = {
      accessManager: addresses.accessManager,
      caller,
      target,
      data: encodeEvmSecurityAgentCalldata(call),
    };
    const { readyAt } = await readEvmOperationSchedule(schedule);
    if (readyAt === 0) {
      const { hash, receipt } = await relayEvm({
        ...schedule,
        mode: "schedule",
        chainId,
        errorAbi: evmSecurityErrorAbi,
        onStageChange,
      });
      const [scheduled] = parseEventLogs({
        abi: accessManagerAbi,
        eventName: "OperationScheduled",
        logs: receipt.logs.filter(
          (l) =>
            l.address.toLowerCase() === addresses.accessManager.toLowerCase(),
        ),
      });
      if (!scheduled) {
        throw new Error(
          `The schedule transaction ${hash} did not emit OperationScheduled.`,
        );
      }
      return { hash, id: null, readyAt: Number(scheduled.args.schedule) };
    }
    if (readyAt > Date.now() / 1000) {
      throw new Error(
        `This action is scheduled on the AccessManager and can be sent from ${new Date(readyAt * 1000).toISOString()}. Submit it again with the same inputs then.`,
      );
    }
  }
  const abi = [...abiFor(call.fn), ...evmSecurityErrorAbi];
  const { hash, receipt } = await sendEvmContractCall({
    abi,
    address: target as Address,
    functionName: EVM_SECURITY_AGENT_FUNCTIONS[call.fn].name,
    args: callArgs,
    account: caller,
    chainId,
    onStageChange,
  });
  const eventName =
    call.fn === "register"
      ? "RecordRegistered"
      : call.fn === "record_inspection"
        ? "InspectionRecorded"
        : null;
  if (!eventName) return { hash, id: null };
  const [log] = parseEventLogs({
    abi,
    eventName,
    logs: receipt.logs.filter(
      (l) => l.address.toLowerCase() === target.toLowerCase(),
    ),
  } as never) as unknown as Array<{
    args: { recordId?: bigint; inspectionId?: bigint };
  }>;
  const value =
    eventName === "RecordRegistered"
      ? log?.args.recordId
      : log?.args.inspectionId;
  return { hash, id: value === undefined ? null : Number(value) };
}
