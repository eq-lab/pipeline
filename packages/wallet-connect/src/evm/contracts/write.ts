// spec: docs/frontend/wallet-flows.md#trustee-evm-contract-client
import {
  getBytecode,
  getConnection,
  getPublicClient,
  getStorageAt,
  getTransaction,
  readContract,
  simulateContract,
  waitForTransactionReceipt,
  writeContract,
} from "@wagmi/core";
import {
  BaseError,
  ContractFunctionRevertedError,
  TransactionNotFoundError,
  encodeFunctionData,
  type Abi,
  type Address,
  type Hex,
  type TransactionReceipt,
} from "viem";
import type { RelayStage } from "../../stellar/contracts/accessManager";
import { evmChainInfo } from "../chains";
import { initEvmWalletConnect } from "../config";
import { readEvmCanCall } from "./accessManager";
import { parseAddress, readMock } from "../mock";

export const EVM_TX_GAS_CAP = 16_777_215n;

export const EIP1967_IMPLEMENTATION_SLOT =
  "0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc";

const MOCK_ADDRESS_KEY = "pipeline.mock.wallet.address";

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
  const pendingKey = [
    connection.address.toLowerCase(),
    address.toLowerCase(),
    encodeFunctionData({ abi, functionName, args } as never),
    String(value ?? 0n),
  ].join("|");
  let hash = readPendingEvmTxs(chainId)[pendingKey];
  if (hash && (await isDroppedTx(config, hash, chainId))) {
    writePendingEvmTx(chainId, pendingKey, undefined);
    hash = undefined;
  }
  if (!hash) {
    await refuseWithoutRole(address, functionName, args, connection.address);
    await simulateContract(config, request as never);
    const publicClient = getPublicClient(config, { chainId });
    if (!publicClient) throw new Error("RPC not ready");
    const estimated = await publicClient.estimateContractGas(request as never);
    const buffered = (estimated * 12n) / 10n;
    const gas = buffered > EVM_TX_GAS_CAP ? EVM_TX_GAS_CAP : buffered;

    onStageChange?.("awaiting-signature");
    hash = await writeContract(config, { ...request, gas } as never);
    writePendingEvmTx(chainId, pendingKey, hash);
  }
  onStageChange?.("confirming");
  const receipt = await waitForTransactionReceipt(config, { hash, chainId });
  writePendingEvmTx(chainId, pendingKey, undefined);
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

function isDroppedTx(
  config: ReturnType<typeof initEvmWalletConnect>,
  hash: Hex,
  chainId: number,
): Promise<boolean> {
  return getTransaction(config, { hash, chainId }).then(
    () => false,
    (err: unknown) => {
      if (err instanceof TransactionNotFoundError) return true;
      throw err;
    },
  );
}

const pendingStorageKey = (chainId: number) =>
  `pipeline.evm.pendingTx.${chainId}`;

export function readPendingEvmTxs(chainId: number): Record<string, Hex> {
  try {
    return JSON.parse(
      localStorage.getItem(pendingStorageKey(chainId)) ?? "{}",
    ) as Record<string, Hex>;
  } catch {
    return {};
  }
}

function writePendingEvmTx(
  chainId: number,
  key: string,
  hash: Hex | undefined,
): void {
  const pending = readPendingEvmTxs(chainId);
  if (hash) pending[key] = hash;
  else delete pending[key];
  localStorage.setItem(pendingStorageKey(chainId), JSON.stringify(pending));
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
