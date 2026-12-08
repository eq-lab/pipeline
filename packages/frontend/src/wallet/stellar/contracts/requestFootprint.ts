/**
 * Spare storage keys for counter-keyed Soroban requests (#2330).
 * spec: GitHub issue #2330
 */

import {
  Address,
  SorobanDataBuilder,
  nativeToScVal,
  scValToNative,
  xdr,
  rpc as SorobanRpc,
} from "@stellar/stellar-sdk";

export const SPARE_REQUEST_KEYS = 3;
export const MAX_REQUEST_ATTEMPTS = 3;

const EXTRA_KEY_BYTES = 92;
const SPARE_WRITE_BYTES_PER_KEY = 512;
const FALLBACK_FEE_PER_KEY = 200_000n;
const FEE_MARGIN_PERCENT = 150n;
// Each extra read-write key costs host CPU that simulation did not meter;
// e2e on #2345 measured up to +14% over the simulated instructions.
export const INSTRUCTIONS_MARGIN_PERCENT = 25;
const FALLBACK_INSTRUCTIONS_FEE_PER_10K = 100n;
const MAX_U32 = 0xffff_ffff;

interface FeeParams {
  entryFee: bigint;
  bytesFee: bigint;
  writeFee1Kb: bigint;
  instructionsFee10k: bigint;
  txMaxInstructions: bigint;
}

const FEE_PARAMS_TTL_MS = 10 * 60_000;
let feeParamsCache: { at: number; value: Promise<FeeParams> } | undefined;

async function loadFeeParams(server: SorobanRpc.Server): Promise<FeeParams> {
  const compute = xdr.LedgerKey.configSetting(
    new xdr.LedgerKeyConfigSetting({
      configSettingId: xdr.ConfigSettingId.configSettingContractComputeV0(),
    }),
  );
  const ledgerCost = xdr.LedgerKey.configSetting(
    new xdr.LedgerKeyConfigSetting({
      configSettingId: xdr.ConfigSettingId.configSettingContractLedgerCostV0(),
    }),
  );
  const bandwidth = xdr.LedgerKey.configSetting(
    new xdr.LedgerKeyConfigSetting({
      configSettingId: xdr.ConfigSettingId.configSettingContractBandwidthV0(),
    }),
  );
  const historical = xdr.LedgerKey.configSetting(
    new xdr.LedgerKeyConfigSetting({
      configSettingId:
        xdr.ConfigSettingId.configSettingContractHistoricalDataV0(),
    }),
  );
  const ledgerCostExt = xdr.LedgerKey.configSetting(
    new xdr.LedgerKeyConfigSetting({
      configSettingId:
        xdr.ConfigSettingId.configSettingContractLedgerCostExtV0(),
    }),
  );
  const { entries } = await server.getLedgerEntries(
    ledgerCost,
    bandwidth,
    historical,
    ledgerCostExt,
    compute,
  );
  let entryFee = 0n;
  let per1Kb = 0n;
  let writeFee1Kb = 0n;
  let instructionsFee10k = 0n;
  let txMaxInstructions = 0n;
  for (const { val } of entries) {
    const setting = val.configSetting();
    switch (setting.switch().name) {
      case "configSettingContractComputeV0": {
        const c = setting.contractCompute();
        instructionsFee10k = BigInt(
          c.feeRatePerInstructionsIncrement().toString(),
        );
        txMaxInstructions = BigInt(c.txMaxInstructions().toString());
        break;
      }
      case "configSettingContractLedgerCostV0": {
        const cost = setting.contractLedgerCost();
        entryFee =
          BigInt(cost.feeDiskReadLedgerEntry().toString()) +
          BigInt(cost.feeWriteLedgerEntry().toString());
        break;
      }
      case "configSettingContractLedgerCostExtV0":
        writeFee1Kb = BigInt(
          setting.contractLedgerCostExt().feeWrite1Kb().toString(),
        );
        break;
      case "configSettingContractBandwidthV0":
        per1Kb += BigInt(setting.contractBandwidth().feeTxSize1Kb().toString());
        break;
      case "configSettingContractHistoricalDataV0":
        per1Kb += BigInt(
          setting.contractHistoricalData().feeHistorical1Kb().toString(),
        );
        break;
    }
  }
  if (
    entryFee === 0n ||
    per1Kb === 0n ||
    writeFee1Kb === 0n ||
    instructionsFee10k === 0n ||
    txMaxInstructions === 0n
  ) {
    throw new Error("fee params missing");
  }
  return {
    entryFee,
    bytesFee: per1Kb,
    writeFee1Kb,
    instructionsFee10k,
    txMaxInstructions,
  };
}

async function feeParams(
  server: SorobanRpc.Server,
): Promise<FeeParams | undefined> {
  try {
    if (!feeParamsCache || Date.now() - feeParamsCache.at > FEE_PARAMS_TTL_MS) {
      feeParamsCache = { at: Date.now(), value: loadFeeParams(server) };
    }
    return await feeParamsCache.value;
  } catch {
    feeParamsCache = undefined;
    return undefined;
  }
}

function feePerExtraKey(params: FeeParams | undefined): bigint {
  if (!params) return FALLBACK_FEE_PER_KEY;
  const { entryFee, bytesFee, writeFee1Kb } = params;
  const raw =
    entryFee +
    (bytesFee * BigInt(EXTRA_KEY_BYTES)) / 1024n +
    (writeFee1Kb * BigInt(SPARE_WRITE_BYTES_PER_KEY)) / 1024n;
  return (raw * FEE_MARGIN_PERCENT) / 100n + 1n;
}

function raisedInstructions(
  simulated: number,
  params: FeeParams | undefined,
): number {
  const raised = Math.ceil(
    (simulated * (100 + INSTRUCTIONS_MARGIN_PERCENT)) / 100,
  );
  const cap = params ? Number(params.txMaxInstructions) : MAX_U32;
  return Math.max(simulated, Math.min(raised, cap, MAX_U32));
}

function instructionsFee(
  extraInstructions: number,
  params: FeeParams | undefined,
): bigint {
  if (extraInstructions <= 0) return 0n;
  const rate = params?.instructionsFee10k ?? FALLBACK_INSTRUCTIONS_FEE_PER_10K;
  const raw = (BigInt(extraInstructions) * rate + 9_999n) / 10_000n;
  return (raw * FEE_MARGIN_PERCENT) / 100n + 1n;
}

function requestKeyId(
  key: xdr.LedgerKey,
  contractId: string,
  name: string,
): bigint | undefined {
  if (key.switch().name !== "contractData") return undefined;
  const data = key.contractData();
  if (data.durability().name !== "persistent") return undefined;
  if (Address.fromScAddress(data.contract()).toString() !== contractId) {
    return undefined;
  }
  const k = data.key();
  if (k.switch().name !== "scvVec") return undefined;
  const [tag, id, ...rest] = k.vec() ?? [];
  if (!tag || !id || rest.length > 0) return undefined;
  if (tag.switch().name !== "scvSymbol") return undefined;
  if (tag.sym().toString() !== name) return undefined;
  if (id.switch().name !== "scvU128") return undefined;
  return scValToNative(id) as bigint;
}

function dataKey(contractId: string, name: string, id: bigint): xdr.LedgerKey {
  return xdr.LedgerKey.contractData(
    new xdr.LedgerKeyContractData({
      contract: new Address(contractId).toScAddress(),
      key: xdr.ScVal.scvVec([
        xdr.ScVal.scvSymbol(name),
        nativeToScVal(id, { type: "u128" }),
      ]),
      durability: xdr.ContractDataDurability.persistent(),
    }),
  );
}

export async function widenRequestFootprint(
  server: SorobanRpc.Server,
  simResult: SorobanRpc.Api.SimulateTransactionSuccessResponse,
  contractId: string,
  names: string[],
): Promise<SorobanRpc.Api.SimulateTransactionSuccessResponse> {
  const data = new SorobanDataBuilder(simResult.transactionData.build());
  const readWrite = data.getReadWrite();
  const extra: xdr.LedgerKey[] = [];
  for (const name of names) {
    for (const key of readWrite) {
      const id = requestKeyId(key, contractId, name);
      if (id === undefined) continue;
      for (let i = 1n; i <= BigInt(SPARE_REQUEST_KEYS); i++) {
        extra.push(dataKey(contractId, name, id + i));
      }
    }
  }
  if (extra.length === 0) return simResult;

  const params = await feeParams(server);
  const res = data.build().resources();
  const instructions = raisedInstructions(res.instructions(), params);
  const fee =
    feePerExtraKey(params) * BigInt(extra.length) +
    instructionsFee(instructions - res.instructions(), params);
  const resourceFee = BigInt(data.build().resourceFee().toString()) + fee;
  data
    .setReadWrite([...readWrite, ...extra])
    .setResources(
      instructions,
      res.diskReadBytes(),
      res.writeBytes() + extra.length * SPARE_WRITE_BYTES_PER_KEY,
    )
    .setResourceFee(resourceFee);
  return {
    ...simResult,
    transactionData: data,
    minResourceFee: (BigInt(simResult.minResourceFee) + fee).toString(),
  };
}

export function builtRequestId(
  txXdr: string,
  contractId: string,
): bigint | undefined {
  const keys = xdr.TransactionEnvelope.fromXDR(txXdr, "base64")
    .v1()
    .tx()
    .ext()
    .sorobanData()
    .resources()
    .footprint()
    .readWrite();
  const ids = keys
    .map((k) => requestKeyId(k, contractId, "Request"))
    .filter((id): id is bigint => id !== undefined);
  return ids.length === 0 ? undefined : ids.reduce((a, b) => (b < a ? b : a));
}
