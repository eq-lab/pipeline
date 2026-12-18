// spec: docs/frontend/wallet-flows.md#trustee-evm-contract-client
import {
  getBytecode,
  getConnection,
  getPublicClient,
  getStorageAt,
  readContract,
  simulateContract,
  waitForTransactionReceipt,
  writeContract,
} from "@wagmi/core";
import {
  BaseError,
  ContractFunctionRevertedError,
  encodeFunctionData,
  type Abi,
  type Address,
  type Hex,
  type TransactionReceipt,
} from "viem";
import {
  EvmTxNotRecordedError,
  EvmTxPendingError,
} from "../../stellar/recordThenSign";
import type { RelayStage } from "../../stellar/contracts/accessManager";
import { evmChainInfo } from "../chains";
import { initEvmWalletConnect } from "../config";
import { readEvmCanCall } from "./accessManager";
import { parseAddress, readMock } from "../mock";

export const EVM_TX_GAS_CAP = 16_777_215n;

export const EIP1967_IMPLEMENTATION_SLOT =
  "0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc";

const MOCK_ADDRESS_KEY = "pipeline.mock.wallet.address";

export interface EvmTxRecorder {
  record(call: {
    chainId: number;
    vault: string;
    target: string;
    calldata: Hex;
    value: string;
  }): Promise<{ pending: boolean; recordId: string }>;
  reportHash(recordId: string, hash: Hex): Promise<unknown>;
  abandon(recordId: string): Promise<unknown>;
}

const NOT_SENT = new Set([
  "UserRejectedRequestError",
  "ConnectorNotConnectedError",
  "ConnectorAccountNotFoundError",
  "ConnectorChainMismatchError",
]);

/** The wallet refused the request or the connector never sent it (#2934). */
function provablyNotSent(err: unknown): boolean {
  for (let e = err; e instanceof Error; e = e.cause) {
    if (NOT_SENT.has(e.name) || (e as { code?: unknown }).code === 4001) {
      return true;
    }
  }
  return false;
}

let evmTxRecorder: EvmTxRecorder | undefined;

export function setEvmTxRecorder(recorder: EvmTxRecorder | undefined): void {
  evmTxRecorder = recorder;
}

export { EvmTxNotRecordedError, EvmTxPendingError };

export interface ReadEvmContractParams {
  abi: Abi;
  address: Address;
  functionName: string;
  args?: readonly unknown[];
  blockNumber?: bigint;
}

export interface SendEvmContractCallParams extends ReadEvmContractParams {
  account: string;
  chainId: number;
  value?: bigint;
  onStageChange?: (stage: RelayStage) => void;
}

export interface SendEvmContractCallResult {
  hash: Hex;
  receipt: TransactionReceipt;
}

function shortAddress(address: string): string {
  return address.length <= 12
    ? address
    : `${address.slice(0, 6)}…${address.slice(-4)}`;
}

export function readEvmContract<T = unknown>({
  abi,
  address,
  functionName,
  args = [],
  blockNumber,
}: ReadEvmContractParams): Promise<T> {
  return readContract(initEvmWalletConnect(), {
    abi,
    address,
    functionName,
    args,
    ...(blockNumber === undefined ? {} : { blockNumber }),
  } as never) as Promise<T>;
}

export async function readEvmContractCode(address: string): Promise<Hex> {
  const config = initEvmWalletConnect();
  const slot = await getStorageAt(config, {
    address: address as Address,
    slot: EIP1967_IMPLEMENTATION_SLOT,
  });
  const word = (slot ?? "0x").slice(2).padStart(64, "0");
  const implementation = /^0+$/.test(word) ? address : `0x${word.slice(-40)}`;
  const code = await getBytecode(config, {
    address: implementation as Address,
  });
  if (!code || code === "0x") {
    throw new Error(`readEvmContractCode: no code at ${implementation}`);
  }
  return code;
}

export async function sendEvmContractCall({
  abi,
  address,
  functionName,
  args = [],
  account,
  chainId,
  value,
  onStageChange,
}: SendEvmContractCallParams): Promise<SendEvmContractCallResult> {
  if (readMock(MOCK_ADDRESS_KEY, parseAddress) !== undefined) {
    throw new Error(
      "[wallet mock] EVM writes are not mockable; connect a real wallet",
    );
  }
  const config = initEvmWalletConnect();
  const connection = getConnection(config);
  if (!connection.address) throw new Error("EVM wallet not connected.");
  if (connection.address.toLowerCase() !== account.toLowerCase()) {
    throw new Error(
      `The connected EVM wallet changed. Reconnect ${shortAddress(account)}.`,
    );
  }
  if (connection.chainId !== chainId) {
    throw new Error(
      `Wrong network: the connected wallet ${connection.address} is on chain ${connection.chainId ?? "unknown"}. Switch it to ${evmChainInfo(chainId).name} (${chainId}) and try again.`,
    );
  }

  const request = {
    abi,
    address,
    functionName,
    args,
    account: connection.address,
    chainId,
    ...(value === undefined ? {} : { value }),
  };
  await refuseWithoutRole(address, functionName, args, connection.address);
  await simulateContract(config, request as never);
  const publicClient = getPublicClient(config, { chainId });
  if (!publicClient) throw new Error("RPC not ready");
  const estimated = await publicClient.estimateContractGas(request as never);
  const buffered = (estimated * 12n) / 10n;
  const gas = buffered > EVM_TX_GAS_CAP ? EVM_TX_GAS_CAP : buffered;

  // Fail closed: the API records the call before the wallet opens (#2915).
  const recorder = evmTxRecorder;
  let recorded: { pending: boolean; recordId: string };
  try {
    if (!recorder) throw new Error("No recorder is configured.");
    recorded = await recorder.record({
      chainId,
      vault: connection.address,
      target: address,
      calldata: encodeFunctionData({ abi, functionName, args } as never),
      value: String(value ?? 0n),
    });
  } catch (e) {
    throw new EvmTxNotRecordedError(e instanceof Error ? e.message : String(e));
  }
  if (recorded.pending) throw new EvmTxPendingError(recorded.recordId);

  onStageChange?.("awaiting-signature");
  let hash: Hex;
  try {
    hash = await writeContract(config, { ...request, gas } as never);
  } catch (e) {
    // #2934: release the lock only when nothing reached the wallet's queue;
    // on any other error Fordefi may still send it, so the lock stays.
    if (provablyNotSent(e)) {
      await recorder.abandon(recorded.recordId).catch(() => undefined);
    }
    throw e;
  }
  // The wallet already holds the tx; a failed report must not hide its hash.
  await recorder.reportHash(recorded.recordId, hash).catch(() => undefined);
  onStageChange?.("confirming");
  const receipt = await waitForTransactionReceipt(config, { hash, chainId });
  if (receipt.status !== "success") {
    throw new Error(`transaction reverted: ${hash}`);
  }
  return { hash, receipt };
}

let accessManager: Address | undefined;

export function setEvmAccessManager(address: string): void {
  accessManager = address ? (address as Address) : undefined;
}

async function refuseWithoutRole(
  address: Address,
  functionName: string,
  args: readonly unknown[],
  caller: Address,
): Promise<void> {
  if (
    !accessManager ||
    address.toLowerCase() !== accessManager.toLowerCase() ||
    (functionName !== "execute" && functionName !== "schedule")
  ) {
    return;
  }
  const target = args[0] as Address;
  const selector = String(args[1]).slice(0, 10);
  const { immediate, delay } = await readEvmCanCall({
    accessManager,
    caller,
    target,
    selector: selector as Hex,
  });
  if (!immediate && delay === 0) {
    throw new Error(
      `The connected wallet ${caller} cannot call this action on ${target}. Connect the vault that holds its role.`,
    );
  }
}

export function isContractRevert(err: unknown): boolean {
  return (
    err instanceof BaseError &&
    err.walk((e) => e instanceof ContractFunctionRevertedError) !== null
  );
}

export async function sendEvmContractCallChecked(
  label: string,
  params: SendEvmContractCallParams,
  send: typeof sendEvmContractCall = sendEvmContractCall,
): Promise<SendEvmContractCallResult> {
  let prompted = false;
  try {
    return await send({
      ...params,
      onStageChange: (stage) => {
        if (stage === "awaiting-signature") prompted = true;
        params.onStageChange?.(stage);
      },
    });
  } catch (err) {
    if (!prompted && isContractRevert(err)) {
      throw new Error(`${label}: simulation error: ${(err as Error).message}`);
    }
    throw err;
  }
}
