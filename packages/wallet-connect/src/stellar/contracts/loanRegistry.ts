// spec: docs/frontend/trustee-flows.md#risk-council-draw-and-rollover-2713
import {
  Contract,
  TransactionBuilder,
  BASE_FEE,
  xdr,
  Address,
  StrKey,
  nativeToScVal,
  scValToNative,
  rpc as SorobanRpc,
  type Transaction,
} from "@stellar/stellar-sdk";
import {
  readOperationSchedule,
  relay,
  type OperationSchedule,
  type RelayParams,
  type RelayStage,
} from "./accessManager";
import { enumTag } from "./enumTag";
import { simulateRead, type SimulateReadOptions } from "./simulateRead";
import { assembleWithFeeMargin, stellarTxValiditySeconds } from "../txValidity";
import { scMap, u64, u128 } from "./scval";

// ── Types ─────────────────────────────────────────────────────────────────────

export interface DrawLoanEconomics {
  borrower_ref: string;
  original_facility_size: string;
  original_senior_tranche: string;
  original_equity_tranche: string;
  original_offtaker_price: string;
  senior_interest_rate: number;
  origination_date: number;
  original_maturity_date: number;
}

export interface DrawLoanArgs {
  metadata_uri: string;
  economics: DrawLoanEconomics;
}

/** Mirrors the contract's `LocationUpdate` / the API's `LocationInput`. */
export interface LocationInput {
  /** One of `Vessel`, `Warehouse`, `TankFarm`, `Other`. */
  location_type: string;
  location_identifier: string;
  tracking_url: string;
  /** Report timestamp (Unix seconds). */
  updated_at: number;
}

export type DrawLoanStage = RelayStage;
export type RolloverStage = DrawLoanStage;

export interface DrawLoanResult {
  hash: string;
  loanId: number | null;
}

// ── ScVal encoding helpers ────────────────────────────────────────────────────

const U128_MAX = 2n ** 128n - 1n;
const U32_MAX = 4_294_967_295;

function invalidInput(field: string, hint = ""): Error {
  return new Error(`drawLoan: invalid draw_loan input ${field}${hint}`);
}

function hexToBytes32(hex: unknown): Uint8Array {
  if (typeof hex !== "string" || !/^[0-9a-fA-F]{64}$/.test(hex)) {
    throw invalidInput(
      "economics.borrower_ref",
      " (expected 32 bytes as 64 hex characters)",
    );
  }
  const bytes = new Uint8Array(32);
  for (let i = 0; i < 32; i++) {
    bytes[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return bytes;
}

function parseAmount(value: unknown, field: string): bigint {
  if (typeof value !== "string" || !/^\d+$/.test(value)) {
    throw invalidInput(
      `economics.${field}`,
      " (expected a base-unit integer string)",
    );
  }
  const n = BigInt(value);
  if (n > U128_MAX) {
    throw invalidInput(`economics.${field}`, " (exceeds u128)");
  }
  return n;
}

function parseDate(value: unknown, field: string): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) {
    throw invalidInput(`economics.${field}`, " (expected unix seconds)");
  }
  return value;
}

function parseRate(value: unknown): number {
  if (
    typeof value !== "number" ||
    !Number.isInteger(value) ||
    value < 0 ||
    value > U32_MAX
  ) {
    throw invalidInput("economics.senior_interest_rate", " (expected a u32)");
  }
  return value;
}

function encodeEconomicsMap(economics: DrawLoanEconomics): xdr.ScVal {
  if (!economics || typeof economics !== "object") {
    throw invalidInput("economics");
  }
  const borrowerRef = hexToBytes32(economics.borrower_ref);
  return scMap([
    ["borrower_ref", nativeToScVal(borrowerRef, { type: "bytes" })],
    [
      "original_equity_tranche",
      u128(
        parseAmount(
          economics.original_equity_tranche,
          "original_equity_tranche",
        ),
      ),
    ],
    [
      "original_facility_size",
      u128(
        parseAmount(economics.original_facility_size, "original_facility_size"),
      ),
    ],
    [
      "original_maturity_date",
      u64(
        parseDate(economics.original_maturity_date, "original_maturity_date"),
      ),
    ],
    [
      "original_offtaker_price",
      u128(
        parseAmount(
          economics.original_offtaker_price,
          "original_offtaker_price",
        ),
      ),
    ],
    [
      "original_senior_tranche",
      u128(
        parseAmount(
          economics.original_senior_tranche,
          "original_senior_tranche",
        ),
      ),
    ],
    [
      "origination_date",
      u64(parseDate(economics.origination_date, "origination_date")),
    ],
    [
      "senior_interest_rate",
      xdr.ScVal.scvU32(parseRate(economics.senior_interest_rate)),
    ],
  ]);
}

export function encodeDrawLoanArgs(args: DrawLoanArgs): xdr.ScVal[] {
  if (
    typeof args?.metadata_uri !== "string" ||
    args.metadata_uri.trim() === ""
  ) {
    throw invalidInput("metadata_uri");
  }
  return [
    xdr.ScVal.scvString(args.metadata_uri),
    encodeEconomicsMap(args.economics),
  ];
}

function toLoanId(native: unknown): number | null {
  const n =
    typeof native === "bigint"
      ? Number(native)
      : typeof native === "number"
        ? native
        : NaN;
  return Number.isInteger(n) && n >= 0 && n <= 0xffffffff ? n : null;
}

/**
 * Encodes `rollover`'s positional args: `(loan_id: u32, new_maturity_timestamp:
 * u64, new_rate: u32)`. Exported for direct unit testing. See the arg-order
 * caveat above.
 */
export function encodeRolloverArgs(
  loanId: number,
  newRateBps: number,
  newMaturity: number,
): xdr.ScVal[] {
  return [
    xdr.ScVal.scvU32(loanId),
    // Rate is stored on-chain at bps × 100 (same scale as `draw_loan`'s
    // `senior_interest_rate = senior_interest_rate_bps * 100`; the indexer reads
    // it back with `/ 100`). Pass the scaled value, not raw bps.
    xdr.ScVal.scvU32(newRateBps * 100),
    u64(newMaturity),
  ];
}

export type CouncilLoanCall =
  | { fn: "draw_loan"; args: DrawLoanArgs }
  | { fn: "rollover"; loanId: number; newRateBps: number; newMaturity: number };

export function encodeCouncilLoanArgs(call: CouncilLoanCall): xdr.ScVal[] {
  return call.fn === "draw_loan"
    ? encodeDrawLoanArgs(call.args)
    : encodeRolloverArgs(call.loanId, call.newRateBps, call.newMaturity);
}

export interface RelayCouncilLoanParams extends Omit<
  RelayParams,
  "target" | "fn" | "args"
> {
  call: CouncilLoanCall;
  registryId: string;
}

export async function relayCouncilLoan({
  call,
  registryId,
  ...rest
}: RelayCouncilLoanParams): Promise<DrawLoanResult> {
  const { hash, returnValue } = await relay({
    ...rest,
    target: registryId,
    fn: call.fn,
    args: encodeCouncilLoanArgs(call),
  });
  let loanId: number | null = null;
  if (call.fn === "draw_loan" && rest.mode === "execute" && returnValue) {
    try {
      loanId = toLoanId(scValToNative(returnValue));
    } catch {
      loanId = null;
    }
  }
  return { hash, loanId };
}

export interface ReadCouncilLoanScheduleParams extends SimulateReadOptions {
  call: CouncilLoanCall;
  accessManagerId: string;
  registryId: string;
  caller: string;
}

export function readCouncilLoanSchedule({
  call,
  registryId,
  ...rest
}: ReadCouncilLoanScheduleParams): Promise<OperationSchedule> {
  return readOperationSchedule({
    ...rest,
    target: registryId,
    fn: call.fn,
    args: encodeCouncilLoanArgs(call),
  });
}

// ── Update lifecycle (issue #872) ─────────────────────────────────────────────

export type UpdateMutableStage = DrawLoanStage;

export interface UpdateMutableParams {
  executorId: string;
  targetId: string;
  caller: string;
  loanId: number;
  status: string;
  metadataUri: string;
  rpcUrl: string;
  networkPassphrase: string;
  signTransaction: (
    xdrStr: string,
    opts?: { networkPassphrase?: string; address?: string },
  ) => Promise<{ signedTxXdr: string; signerAddress?: string }>;
  onStageChange?: (stage: UpdateMutableStage) => void;
}

export interface UpdateMutableResult {
  hash: string;
}

export function encodeUpdateMutableArgs(
  loanId: number,
  status: string,
  metadataUri: string,
): xdr.ScVal[] {
  return [
    xdr.ScVal.scvU32(loanId),
    xdr.ScVal.scvVec([xdr.ScVal.scvSymbol(status)]),
    xdr.ScVal.scvString(metadataUri),
  ];
}

export interface BuildUpdateMutableEnvelopeParams {
  executorId: string;
  targetId: string;
  caller: string;
  loanId: number;
  status: string;
  metadataUri: string;
  rpcUrl: string;
  networkPassphrase: string;
}

export async function buildUpdateMutableEnvelope({
  executorId,
  targetId,
  caller,
  loanId,
  status,
  metadataUri,
  rpcUrl,
  networkPassphrase,
}: BuildUpdateMutableEnvelopeParams): Promise<string> {
  if (!executorId) {
    throw new Error("buildUpdateMutableEnvelope: executorId must not be empty");
  }
  if (!targetId) {
    throw new Error("buildUpdateMutableEnvelope: targetId must not be empty");
  }
  if (!caller) {
    throw new Error("buildUpdateMutableEnvelope: caller must not be empty");
  }

  const contract = new Contract(executorId);
  const server = new SorobanRpc.Server(rpcUrl, {
    allowHttp: rpcUrl.startsWith("http://"),
  });

  const sourceAccount = await server.getAccount(caller);

  const op = contract.call(
    "execute",
    new Address(targetId).toScVal(),
    xdr.ScVal.scvSymbol("update_mutable"),
    xdr.ScVal.scvVec(encodeUpdateMutableArgs(loanId, status, metadataUri)),
    new Address(caller).toScVal(),
  );

  const tx = new TransactionBuilder(sourceAccount, {
    fee: BASE_FEE,
    networkPassphrase,
  })
    .addOperation(op)
    .setTimeout(stellarTxValiditySeconds())
    .build();

  const simResult = await server.simulateTransaction(tx);

  if (SorobanRpc.Api.isSimulationError(simResult)) {
    throw new Error(`updateMutable simulation error: ${simResult.error}`);
  }

  const assembled = assembleWithFeeMargin(tx, simResult).build();
  return assembled.toXDR();
}

export async function updateMutable({
  executorId,
  targetId,
  caller,
  loanId,
  status,
  metadataUri,
  rpcUrl,
  networkPassphrase,
  signTransaction,
  onStageChange,
}: UpdateMutableParams): Promise<UpdateMutableResult> {
  onStageChange?.("awaiting-signature");

  const assembledXdr = await buildUpdateMutableEnvelope({
    executorId,
    targetId,
    caller,
    loanId,
    status,
    metadataUri,
    rpcUrl,
    networkPassphrase,
  });

  const { signedTxXdr } = await signTransaction(assembledXdr, {
    networkPassphrase,
    address: caller,
  });

  onStageChange?.("submitting");

  const server = new SorobanRpc.Server(rpcUrl, {
    allowHttp: rpcUrl.startsWith("http://"),
  });
  const signedTx = TransactionBuilder.fromXDR(signedTxXdr, networkPassphrase);

  const sendResult = await server.sendTransaction(signedTx as Transaction);

  if (sendResult.status === "ERROR") {
    throw new Error(
      `updateMutable: sendTransaction failed: status=ERROR hash=${sendResult.hash}`,
    );
  }

  onStageChange?.("confirming");

  const finalResult = await server.pollTransaction(sendResult.hash);

  if (finalResult.status !== SorobanRpc.Api.GetTransactionStatus.SUCCESS) {
    throw new Error(
      `updateMutable: transaction ${sendResult.hash} failed with status ${finalResult.status}`,
    );
  }

  return { hash: sendResult.hash };
}

// ── Repayment data ────────────────────────────────────────────────────────────

export interface RepaymentInput {
  offtaker_received: string;
  senior_principal_repaid: string;
  senior_interest: string;
  equity_distributed: string;
  mgmt_fee: string;
  perf_fee: string;
  oet_alloc: string;
}

export function encodeRepaymentData(r: RepaymentInput): xdr.ScVal {
  return scMap([
    ["equity_distributed", u128(BigInt(r.equity_distributed))],
    ["mgmt_fee", u128(BigInt(r.mgmt_fee))],
    ["oet_alloc", u128(BigInt(r.oet_alloc))],
    ["offtaker_received", u128(BigInt(r.offtaker_received))],
    ["perf_fee", u128(BigInt(r.perf_fee))],
    ["senior_interest", u128(BigInt(r.senior_interest))],
    ["senior_principal_repaid", u128(BigInt(r.senior_principal_repaid))],
  ]);
}

export interface ReadNextRepaymentIdParams {
  registryId: string;
  loanId: number;
  rpcUrl: string;
  networkPassphrase: string;
}

export async function readNextRepaymentId({
  registryId,
  loanId,
  rpcUrl,
  networkPassphrase,
}: ReadNextRepaymentIdParams): Promise<number> {
  if (!registryId) {
    throw new Error("readNextRepaymentId: registryId must not be empty");
  }
  const data = (await simulateRead(
    registryId,
    "mutable_loan_data",
    [xdr.ScVal.scvU32(loanId)],
    { rpcUrl, networkPassphrase, label: "readNextRepaymentId" },
  )) as { next_repayment_id?: number | bigint };
  const next = Number(data?.next_repayment_id);
  if (!Number.isInteger(next) || next < 0) {
    throw new Error("readNextRepaymentId: next_repayment_id missing");
  }
  return next;
}

export interface ReadRepaymentParams extends ReadNextRepaymentIdParams {
  repaymentId: number;
}

const REPAYMENT_KEYS = [
  "offtaker_received",
  "senior_principal_repaid",
  "senior_interest",
  "equity_distributed",
  "mgmt_fee",
  "perf_fee",
  "oet_alloc",
] as const;

export async function readRepaymentData({
  registryId,
  loanId,
  repaymentId,
  rpcUrl,
  networkPassphrase,
}: ReadRepaymentParams): Promise<RepaymentInput> {
  if (!registryId) {
    throw new Error("readRepaymentData: registryId must not be empty");
  }
  const data = (await simulateRead(
    registryId,
    "repayment_data",
    [xdr.ScVal.scvU32(loanId), xdr.ScVal.scvU32(repaymentId)],
    { rpcUrl, networkPassphrase },
  )) as Record<string, bigint | number | string | undefined>;
  const out = {} as Record<(typeof REPAYMENT_KEYS)[number], string>;
  for (const key of REPAYMENT_KEYS) {
    const raw = data?.[key];
    if (raw === undefined || raw === null) {
      throw new Error(`readRepaymentData: ${key} missing`);
    }
    out[key] = String(raw);
  }
  return out;
}

export async function readIsRepaymentReversed({
  registryId,
  loanId,
  repaymentId,
  rpcUrl,
  networkPassphrase,
}: ReadRepaymentParams): Promise<boolean> {
  if (!registryId) {
    throw new Error("readIsRepaymentReversed: registryId must not be empty");
  }
  const reversed = await simulateRead(
    registryId,
    "is_repayment_reversed",
    [xdr.ScVal.scvU32(loanId), xdr.ScVal.scvU32(repaymentId)],
    { rpcUrl, networkPassphrase },
  );
  return reversed === true;
}

// ── Close loan (issue #884) ───────────────────────────────────────────────────

/**
 * Soroban client for the trustee's `close_loan` on-chain call (issue #884) —
 * `LoanRegistry.closeLoan`, through the same executor proxy as `draw_loan`:
 *
 *   executor.execute(target, function: Symbol("close_loan"), args, caller)
 *
 * Moves the loan to `Closed`. Emits `LoanClosed { reason }`. Confirmed against
 * the deployed Rust source:
 *
 *   pub enum ClosureReason { None, ScheduledMaturity, EarlyRepayment, Default, OtherWriteDown }
 *   pub fn close_loan(e: &Env, loan_id: u32, reason: ClosureReason)
 *
 * so the two wire args are `[u32 loan_id, ClosureReason]`. `ClosureReason` is a
 * unit-variant enum → `scvVec([scvSymbol(variant)])` (same shape as `LoanStatus`
 * / `draw_loan`'s `location_type`). TRUSTEE may close with `ScheduledMaturity` or
 * `EarlyRepayment` (the repayment-close reasons #884 uses).
 */
export type CloseLoanStage = DrawLoanStage;

export interface CloseLoanParams {
  executorId: string;
  targetId: string;
  caller: string;
  loanId: number;
  /** A `ClosureReason` variant: `ScheduledMaturity` | `EarlyRepayment` (repayment closes). */
  reason: string;
  rpcUrl: string;
  networkPassphrase: string;
  signTransaction: (
    xdrStr: string,
    opts?: { networkPassphrase?: string; address?: string },
  ) => Promise<{ signedTxXdr: string; signerAddress?: string }>;
  onStageChange?: (stage: CloseLoanStage) => void;
}

export interface CloseLoanResult {
  hash: string;
}

/**
 * Encodes `close_loan`'s two positional args: `[loan_id: u32, reason:
 * ClosureReason]`. Exported for unit testing.
 */
export function encodeCloseLoanArgs(
  loanId: number,
  reason: string,
): xdr.ScVal[] {
  return [
    xdr.ScVal.scvU32(loanId),
    xdr.ScVal.scvVec([xdr.ScVal.scvSymbol(reason)]),
  ];
}

export interface BuildCloseLoanEnvelopeParams {
  executorId: string;
  targetId: string;
  caller: string;
  loanId: number;
  reason: string;
  rpcUrl: string;
  networkPassphrase: string;
}

/**
 * Builds, simulates, and assembles the `execute(target, "close_loan", args,
 * caller)` transaction — unsigned XDR ready for `signTransaction`. Mirrors
 * `buildRecordPaymentEnvelope`.
 */
export async function buildCloseLoanEnvelope({
  executorId,
  targetId,
  caller,
  loanId,
  reason,
  rpcUrl,
  networkPassphrase,
}: BuildCloseLoanEnvelopeParams): Promise<string> {
  if (!executorId) {
    throw new Error("buildCloseLoanEnvelope: executorId must not be empty");
  }
  if (!targetId) {
    throw new Error("buildCloseLoanEnvelope: targetId must not be empty");
  }
  if (!caller) {
    throw new Error("buildCloseLoanEnvelope: caller must not be empty");
  }

  const contract = new Contract(executorId);
  const server = new SorobanRpc.Server(rpcUrl, {
    allowHttp: rpcUrl.startsWith("http://"),
  });

  const sourceAccount = await server.getAccount(caller);

  const op = contract.call(
    "execute",
    new Address(targetId).toScVal(),
    xdr.ScVal.scvSymbol("close_loan"),
    xdr.ScVal.scvVec(encodeCloseLoanArgs(loanId, reason)),
    new Address(caller).toScVal(),
  );

  const tx = new TransactionBuilder(sourceAccount, {
    fee: BASE_FEE,
    networkPassphrase,
  })
    .addOperation(op)
    .setTimeout(stellarTxValiditySeconds())
    .build();

  const simResult = await server.simulateTransaction(tx);

  if (SorobanRpc.Api.isSimulationError(simResult)) {
    throw new Error(`closeLoan simulation error: ${simResult.error}`);
  }

  const assembled = assembleWithFeeMargin(tx, simResult).build();
  return assembled.toXDR();
}

/**
 * Signs and submits the trustee-wallet-signed `close_loan` end-to-end: build
 * envelope (incl. the verifying `simulateTransaction`) → sign → submit → poll to
 * a terminal status. Mirrors `recordPayment`.
 */
export async function closeLoan({
  executorId,
  targetId,
  caller,
  loanId,
  reason,
  rpcUrl,
  networkPassphrase,
  signTransaction,
  onStageChange,
}: CloseLoanParams): Promise<CloseLoanResult> {
  onStageChange?.("awaiting-signature");

  const assembledXdr = await buildCloseLoanEnvelope({
    executorId,
    targetId,
    caller,
    loanId,
    reason,
    rpcUrl,
    networkPassphrase,
  });

  const { signedTxXdr } = await signTransaction(assembledXdr, {
    networkPassphrase,
    address: caller,
  });

  onStageChange?.("submitting");

  const server = new SorobanRpc.Server(rpcUrl, {
    allowHttp: rpcUrl.startsWith("http://"),
  });
  const signedTx = TransactionBuilder.fromXDR(signedTxXdr, networkPassphrase);

  const sendResult = await server.sendTransaction(signedTx as Transaction);

  if (sendResult.status === "ERROR") {
    throw new Error(
      `closeLoan: sendTransaction failed: status=ERROR hash=${sendResult.hash}`,
    );
  }

  onStageChange?.("confirming");

  const finalResult = await server.pollTransaction(sendResult.hash);

  if (finalResult.status !== SorobanRpc.Api.GetTransactionStatus.SUCCESS) {
    throw new Error(
      `closeLoan: transaction ${sendResult.hash} failed with status ${finalResult.status}`,
    );
  }

  return { hash: sendResult.hash };
}

// ── disbursement reads ────────────────────────────────────────────────────────

export interface LoanDisbursementState {
  status: string;
  carvedOut: boolean;
  disbursed: string;
  originalSeniorTranche: string;
}

export async function readLoanDisbursementState({
  registryId,
  loanId,
  rpcUrl,
  networkPassphrase,
}: ReadNextRepaymentIdParams): Promise<LoanDisbursementState> {
  if (!registryId) {
    throw new Error("readLoanDisbursementState: registryId must not be empty");
  }
  const arg = () => [nativeToScVal(loanId, { type: "u32" })];
  const opts = { rpcUrl, networkPassphrase };
  const [mutable, immutable] = (await Promise.all([
    simulateRead(registryId, "mutable_loan_data", arg(), opts),
    simulateRead(registryId, "immutable_loan_data", arg(), opts),
  ])) as [
    Record<string, unknown> | undefined,
    Record<string, unknown> | undefined,
  ];
  const field = (data: Record<string, unknown> | undefined, key: string) => {
    const raw = data?.[key];
    if (raw === undefined || raw === null) {
      throw new Error(`readLoanDisbursementState: ${key} missing`);
    }
    return raw;
  };
  return {
    status: enumTag(field(mutable, "status")),
    carvedOut: mutable?.carved_out === true,
    disbursed: String(field(mutable, "disbursed")),
    originalSeniorTranche: String(field(immutable, "original_senior_tranche")),
  };
}

export async function readLoanOwner({
  registryId,
  loanId,
  rpcUrl,
  networkPassphrase,
}: ReadNextRepaymentIdParams): Promise<string> {
  if (!registryId) {
    throw new Error("readLoanOwner: registryId must not be empty");
  }
  const owner = await simulateRead(
    registryId,
    "owner_of",
    [nativeToScVal(loanId, { type: "u32" })],
    { rpcUrl, networkPassphrase },
  );
  if (
    typeof owner !== "string" ||
    !(StrKey.isValidEd25519PublicKey(owner) || StrKey.isValidContract(owner))
  ) {
    throw new Error("readLoanOwner: owner is not a Stellar address");
  }
  return owner;
}
