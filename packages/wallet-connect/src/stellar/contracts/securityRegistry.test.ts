// spec: docs/frontend/trustee-flows.md#risk-council-security-actions
import { describe, it, expect, vi, beforeEach } from "vitest";
import { scValToNative, StrKey, xdr } from "@stellar/stellar-sdk";

const { mockRelay, mockReadOperationSchedule, mockSimulateRead } = vi.hoisted(
  () => ({
    mockRelay: vi.fn(),
    mockReadOperationSchedule: vi.fn(),
    mockSimulateRead: vi.fn(),
  }),
);

vi.mock("./accessManager", () => ({
  relay: mockRelay,
  readOperationSchedule: mockReadOperationSchedule,
}));
vi.mock("./simulateRead", () => ({ simulateRead: mockSimulateRead }));

import {
  decimal7ToI128,
  encodeNewInspection,
  encodeRecordInspectionArgs,
  encodeSecurityRegistryArgs,
  inspectionMeasuresQuantity,
  INSPECTION_KINDS,
  type NewInspectionInput,
  isSecurityBenchmark,
  readSecurityInspectors,
  readSecurityRegistrySchedule,
  relaySecurityRegistry,
  securityReasonHash,
  securityTermsShapeFromWasm,
  type SecurityTermsInput,
} from "./securityRegistry";

const HASH = "cd".repeat(32);
const base = {
  registryId: "CSEC",
  rpcUrl: "https://rpc.test",
  networkPassphrase: "Test SDF Network ; September 2015",
};
const G1 = StrKey.encodeEd25519PublicKey(Buffer.alloc(32, 1));
const G2 = StrKey.encodeEd25519PublicKey(Buffer.alloc(32, 2));
const C1 = StrKey.encodeContract(Buffer.alloc(32, 7));

const TERMS: SecurityTermsInput = {
  advanceRatioBps: 7000,
  marginCallRatioBps: 8000,
  curePeriod: 604800,
  priceStaleAfter: "86400",
  paymentTerm: "Da",
  gracePeriod: 259200,
  defaultRate: 20000,
  attestationInterval: 2592000,
  inspectionInterval: 2592000,
  toleranceBps: 50,
  gradeToleranceBps: 25,
};

beforeEach(() => {
  vi.clearAllMocks();
});

describe("encodeSecurityRegistryArgs set_terms", () => {
  it("encodes the 15-field Terms when both extras are given, and only then", () => {
    const full = { ...TERMS, defaultRatioBps: 9000, originatorFeeRate: 10000 };
    const args = encodeSecurityRegistryArgs({
      fn: "set_terms",
      loanId: 9,
      terms: full,
    });
    const keys = args[1]!.map()!.map((e) => e.key().sym().toString());
    expect(keys).toHaveLength(15);
    expect(keys).toEqual([...keys].sort());
    const native = scValToNative(args[1]!) as Record<string, unknown>;
    expect(native).toMatchObject({
      default_breach_at: 0n,
      margin_call_at: 0n,
      default_ratio_bps: 9000,
      originator_fee_rate: 10000,
    });
    for (const terms of [
      { ...TERMS, defaultRatioBps: 9000 },
      { ...TERMS, originatorFeeRate: 10000 },
      { ...full, defaultRatioBps: 7999 },
    ]) {
      expect(() =>
        encodeSecurityRegistryArgs({ fn: "set_terms", loanId: 9, terms }),
      ).toThrow(/encodeSecurityRegistryArgs/);
    }
  });

  it("encodes loan id and a sorted 12-field Terms map", () => {
    const args = encodeSecurityRegistryArgs({
      fn: "set_terms",
      loanId: 9,
      terms: TERMS,
    });
    expect(args.map((a) => a.switch().name)).toEqual(["scvU32", "scvMap"]);
    const entries = args[1]!.map()!;
    const keys = entries.map((e) => e.key().sym().toString());
    expect(keys).toEqual([
      "advance_ratio_bps",
      "attestation_interval",
      "cure_period",
      "default_rate",
      "grace_period",
      "grade_tolerance_bps",
      "inspection_interval",
      "margin_call_at",
      "margin_call_ratio_bps",
      "payment_term",
      "price_stale_after",
      "tolerance_bps",
    ]);
    expect(keys).toEqual([...keys].sort());
    const types = Object.fromEntries(
      entries.map((e) => [e.key().sym().toString(), e.val().switch().name]),
    );
    expect(types).toEqual({
      advance_ratio_bps: "scvU32",
      attestation_interval: "scvU64",
      cure_period: "scvU64",
      default_rate: "scvU32",
      grace_period: "scvU64",
      grade_tolerance_bps: "scvU32",
      inspection_interval: "scvU64",
      margin_call_at: "scvU64",
      margin_call_ratio_bps: "scvU32",
      payment_term: "scvVec",
      price_stale_after: "scvU64",
      tolerance_bps: "scvU32",
    });
  });

  it("sends margin_call_at = 0 and the payment term as vec[symbol]", () => {
    const args = encodeSecurityRegistryArgs({
      fn: "set_terms",
      loanId: 1,
      terms: TERMS,
    });
    const native = scValToNative(args[1]!) as Record<string, unknown>;
    expect(native.margin_call_at).toBe(0n);
    expect(native.payment_term).toEqual(["Da"]);
    expect(native.price_stale_after).toBe(86400n);
    expect(native.default_rate).toBe(20000);
    expect(native.advance_ratio_bps).toBe(7000);
  });

  it("rejects bad terms", () => {
    const bad = (terms: Partial<SecurityTermsInput>, loanId = 1) =>
      expect(() =>
        encodeSecurityRegistryArgs({
          fn: "set_terms",
          loanId,
          terms: { ...TERMS, ...terms },
        }),
      ).toThrow(/encodeSecurityRegistryArgs/);
    bad({ advanceRatioBps: 9000, marginCallRatioBps: 8000 });
    bad({ advanceRatioBps: 1.5 });
    bad({ toleranceBps: -1 });
    bad({ defaultRate: 2 ** 32 });
    bad({ curePeriod: "1.5" });
    bad({ gracePeriod: -5 });
    bad({ inspectionInterval: (2n ** 64n).toString() });
    bad({ paymentTerm: "Cash" as never });
    bad({}, -1);
  });
});

describe("encodeSecurityRegistryArgs resolve_flag / release_with_consent", () => {
  it("resolve_flag encodes [u32 record, u32 inspection, vec[symbol], bytes32]", () => {
    const args = encodeSecurityRegistryArgs({
      fn: "resolve_flag",
      recordId: 4,
      inspectionId: 11,
      outcome: "TopUpRequired",
      reasonHash: HASH,
    });
    expect(args.map((a) => a.switch().name)).toEqual([
      "scvU32",
      "scvU32",
      "scvVec",
      "scvBytes",
    ]);
    expect(scValToNative(args[0]!)).toBe(4);
    expect(scValToNative(args[1]!)).toBe(11);
    expect(scValToNative(args[2]!)).toEqual(["TopUpRequired"]);
    expect(
      Buffer.from(scValToNative(args[3]!) as Uint8Array).toString("hex"),
    ).toBe(HASH);
  });

  it("release_with_consent encodes [u32, bytes32]", () => {
    const args = encodeSecurityRegistryArgs({
      fn: "release_with_consent",
      recordId: 12,
      consentHash: HASH,
    });
    expect(args.map((a) => a.switch().name)).toEqual(["scvU32", "scvBytes"]);
    expect(scValToNative(args[0]!)).toBe(12);
  });

  it("rejects bad hashes, outcomes and ids", () => {
    const bad = (call: Parameters<typeof encodeSecurityRegistryArgs>[0]) =>
      expect(() => encodeSecurityRegistryArgs(call)).toThrow(
        /encodeSecurityRegistryArgs/,
      );
    bad({
      fn: "resolve_flag",
      recordId: 1,
      inspectionId: 2,
      outcome: "Accepted",
      reasonHash: "zz",
    });
    bad({
      fn: "resolve_flag",
      recordId: 1,
      inspectionId: 2,
      outcome: "Nope" as never,
      reasonHash: HASH,
    });
    bad({
      fn: "resolve_flag",
      recordId: 1,
      outcome: "Accepted",
      reasonHash: HASH,
    });
    bad({
      fn: "resolve_flag",
      recordId: 1,
      inspectionId: -1,
      outcome: "Accepted",
      reasonHash: HASH,
    });
    bad({
      fn: "release_with_consent",
      recordId: 1,
      consentHash: HASH.toUpperCase(),
    });
    bad({ fn: "release_with_consent", recordId: -1, consentHash: HASH });
  });
});

describe("encodeSecurityRegistryArgs set_inspectors", () => {
  it("encodes a vec of addresses in the given order", () => {
    const args = encodeSecurityRegistryArgs({
      fn: "set_inspectors",
      inspectors: [G2, C1, G1],
    });
    expect(args).toHaveLength(1);
    expect(args[0]!.switch().name).toBe("scvVec");
    expect(scValToNative(args[0]!)).toEqual([G2, C1, G1]);
  });

  it("allows an empty list", () => {
    const args = encodeSecurityRegistryArgs({
      fn: "set_inspectors",
      inspectors: [],
    });
    expect(scValToNative(args[0]!)).toEqual([]);
  });

  it("rejects a bad Strkey and duplicates", () => {
    expect(() =>
      encodeSecurityRegistryArgs({ fn: "set_inspectors", inspectors: ["x"] }),
    ).toThrow(/invalid inspector/);
    expect(() =>
      encodeSecurityRegistryArgs({
        fn: "set_inspectors",
        inspectors: [G1, G1],
      }),
    ).toThrow(/duplicate inspector/);
  });
});

describe("relaySecurityRegistry / readSecurityRegistrySchedule", () => {
  it("relays with target = registry, fn and encoded args in both modes", async () => {
    mockRelay.mockResolvedValue({ hash: "H" });
    for (const mode of ["schedule", "execute"] as const) {
      await relaySecurityRegistry({
        mode,
        call: { fn: "release_with_consent", recordId: 5, consentHash: HASH },
        accessManagerId: "CAM",
        caller: "GCALLER",
        signTransaction: vi.fn(),
        ...base,
      });
      const arg = mockRelay.mock.calls.at(-1)![0];
      expect(arg.mode).toBe(mode);
      expect(arg.target).toBe("CSEC");
      expect(arg.fn).toBe("release_with_consent");
      expect(scValToNative(arg.args[0])).toBe(5);
      expect(arg.accessManagerId).toBe("CAM");
    }
  });

  it("forwards schedule reads to readOperationSchedule", async () => {
    mockReadOperationSchedule.mockResolvedValue({
      operationId: "x",
      readyAt: 9,
    });
    const out = await readSecurityRegistrySchedule({
      call: { fn: "set_inspectors", inspectors: [G1] },
      accessManagerId: "CAM",
      caller: "GCALLER",
      ...base,
    });
    expect(out).toEqual({ operationId: "x", readyAt: 9 });
    const arg = mockReadOperationSchedule.mock.calls[0]![0];
    expect(arg.target).toBe("CSEC");
    expect(arg.fn).toBe("set_inspectors");
  });
});

describe("securityReasonHash", () => {
  it("is the sha256 of the trimmed UTF-8 text", async () => {
    const known =
      "9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08";
    expect(await securityReasonHash("test")).toBe(known);
    expect(await securityReasonHash("  test \n")).toBe(known);
  });
});

describe("readSecurityInspectors", () => {
  it("reads the inspectors view and returns strings", async () => {
    mockSimulateRead.mockResolvedValue([G1, G2]);
    expect(await readSecurityInspectors(base)).toEqual([G1, G2]);
    expect(mockSimulateRead.mock.calls[0]![0]).toBe("CSEC");
    expect(mockSimulateRead.mock.calls[0]![1]).toBe("inspectors");
    expect(mockSimulateRead.mock.calls[0]![2]).toEqual([]);
  });

  it("treats a missing result as empty and rejects an empty registry id", async () => {
    mockSimulateRead.mockResolvedValue(undefined);
    expect(await readSecurityInspectors(base)).toEqual([]);
    await expect(
      readSecurityInspectors({ ...base, registryId: "" }),
    ).rejects.toThrow(/registryId/);
  });
});

describe("encodeSecurityRegistryArgs revalue", () => {
  const call = (valuePerUnit: string, extra = {}) => ({
    fn: "revalue" as const,
    recordId: 4,
    valuePerUnit,
    benchmark: "LME_Cu",
    reportHash: HASH,
    ...extra,
  });

  it("encodes u32 id, i128 raw at 7 dp, Symbol benchmark and bytes32 hash", () => {
    const args = encodeSecurityRegistryArgs(call("1250.5"));
    expect(args).toHaveLength(4);
    expect(scValToNative(args[0]!)).toBe(4);
    expect(args[1]!.switch().name).toBe("scvI128");
    expect(scValToNative(args[1]!)).toBe(12505000000n);
    expect(args[2]!.switch().name).toBe("scvSymbol");
    expect(scValToNative(args[2]!)).toBe("LME_Cu");
    expect(args[3]!.switch().name).toBe("scvBytes");
  });

  it("allows zero and 7 dp, rejects negatives, 8 dp, empty and text", () => {
    expect(decimal7ToI128("0")).toBe(0n);
    expect(decimal7ToI128("100.0000000")).toBe(1000000000n);
    expect(decimal7ToI128("0.0000001")).toBe(1n);
    for (const bad of ["-1", "1.12345678", "", "abc", "1e3", ".5"]) {
      expect(() => decimal7ToI128(bad)).toThrow(/invalid value per unit/);
    }
  });

  it("rejects a bad Symbol, a 33-char Symbol and a bad hash", () => {
    expect(() =>
      encodeSecurityRegistryArgs(call("1", { benchmark: "bad name" })),
    ).toThrow(/benchmark/);
    expect(() =>
      encodeSecurityRegistryArgs(call("1", { benchmark: "a".repeat(33) })),
    ).toThrow(/benchmark/);
    expect(() =>
      encodeSecurityRegistryArgs(call("1", { reportHash: "xyz" })),
    ).toThrow(/reportHash/);
    expect(isSecurityBenchmark("a".repeat(32))).toBe(true);
  });
});

describe("encodeSecurityRegistryArgs record_extension_consent", () => {
  const call = (newMaturity: number | string, extra = {}) => ({
    fn: "record_extension_consent" as const,
    loanId: 9,
    newMaturity,
    consentHash: HASH,
    ...extra,
  });

  it("encodes u32 loan id, u64 maturity and bytes32 hash", () => {
    const args = encodeSecurityRegistryArgs(call(1798675200));
    expect(args).toHaveLength(3);
    expect(scValToNative(args[0]!)).toBe(9);
    expect(args[1]!.switch().name).toBe("scvU64");
    expect(scValToNative(args[1]!)).toBe(1798675200n);
    expect(args[2]!.switch().name).toBe("scvBytes");
  });

  it("enforces u64 bounds and a valid hash", () => {
    expect(() =>
      encodeSecurityRegistryArgs(call((2n ** 64n).toString())),
    ).toThrow(/newMaturity/);
    expect(() => encodeSecurityRegistryArgs(call(-1))).toThrow(/newMaturity/);
    expect(() =>
      encodeSecurityRegistryArgs(call(1, { consentHash: "zz" })),
    ).toThrow(/consentHash/);
  });

  it("relays through the AccessManager with the registry as target", async () => {
    mockRelay.mockResolvedValue({ hash: "h" });
    await relaySecurityRegistry({
      ...base,
      mode: "execute",
      caller: G1,
      accessManagerId: "CAM",
      signTransaction: vi.fn(),
      call: call(1798675200),
    });
    expect(mockRelay.mock.calls[0]![0]).toMatchObject({
      target: "CSEC",
      fn: "record_extension_consent",
    });
  });
});

describe("encodeNewInspection", () => {
  const input: NewInspectionInput = {
    inspector: G2,
    kind: "DraftSurvey",
    inspectedAt: 1798675200,
    region: "Santos",
    siteHash: HASH,
    quantity: "1234.5",
    grade: "0",
    certificateHash: "ab".repeat(32),
    certificateNo: "CERT-1",
  };

  it("builds the sorted map with the contract's types", () => {
    const val = encodeNewInspection(input);
    expect(val.switch().name).toBe("scvMap");
    const entries = val.map()!;
    expect(entries.map((e) => e.key().sym().toString())).toEqual([
      "certificate_hash",
      "certificate_no",
      "grade",
      "inspected_at",
      "inspector",
      "kind",
      "quantity",
      "region",
      "site_hash",
    ]);
    expect(entries.map((e) => e.val().switch().name)).toEqual([
      "scvBytes",
      "scvString",
      "scvI128",
      "scvU64",
      "scvAddress",
      "scvVec",
      "scvI128",
      "scvString",
      "scvBytes",
    ]);
    expect(scValToNative(entries[6]!.val())).toBe(12345000000n);
    expect(scValToNative(entries[2]!.val())).toBe(0n);
    expect(scValToNative(entries[3]!.val())).toBe(1798675200n);
    expect(scValToNative(entries[5]!.val())).toEqual(["DraftSurvey"]);
  });

  it("is stable for a fixed input", () => {
    expect(encodeNewInspection(input).toXDR("base64")).toBe(
      encodeNewInspection({ ...input }).toXDR("base64"),
    );
  });

  it("rejects bad quantity, grade, inspector, kind, hash and u64", () => {
    expect(() => encodeNewInspection({ ...input, quantity: "-1" })).toThrow(
      /quantity/,
    );
    expect(() =>
      encodeNewInspection({ ...input, quantity: "1.12345678" }),
    ).toThrow(/quantity/);
    expect(() => encodeNewInspection({ ...input, grade: "-0.5" })).toThrow(
      /grade/,
    );
    expect(() => encodeNewInspection({ ...input, inspector: "GBAD" })).toThrow(
      /inspector/,
    );
    expect(() =>
      encodeNewInspection({ ...input, kind: "Other" as never }),
    ).toThrow(/kind/);
    expect(() =>
      encodeNewInspection({ ...input, certificateHash: "zz" }),
    ).toThrow(/certificateHash/);
    expect(() => encodeNewInspection({ ...input, siteHash: "" })).toThrow(
      /siteHash/,
    );
    expect(() =>
      encodeNewInspection({ ...input, inspectedAt: (2n ** 64n).toString() }),
    ).toThrow(/inspectedAt/);
  });

  it("lists the kinds in contract order and flags the sampling assay", () => {
    expect(INSPECTION_KINDS).toEqual([
      "LoadingTally",
      "DraftSurvey",
      "SamplingAssay",
      "DischargeSurvey",
      "StockCount",
    ]);
    expect(inspectionMeasuresQuantity("SamplingAssay")).toBe(false);
    expect(inspectionMeasuresQuantity("StockCount")).toBe(true);
  });

  it("puts the caller first and enforces u32 ids", () => {
    const record = encodeRecordInspectionArgs(G1, 7, input);
    expect(record.map((a) => a.switch().name)).toEqual([
      "scvAddress",
      "scvU32",
      "scvMap",
    ]);
    expect(scValToNative(record[1]!)).toBe(7);
    expect(() => encodeRecordInspectionArgs(G1, 2 ** 32, input)).toThrow(
      /recordId/,
    );
  });
});

function leb128(n: number): number[] {
  const out: number[] = [];
  do {
    out.push((n & 0x7f) | (n >= 0x80 ? 0x80 : 0));
    n >>= 7;
  } while (n > 0);
  return out;
}

function wasmWithTerms(fields: string[]): Buffer {
  const entry = xdr.ScSpecEntry.scSpecEntryUdtStructV0(
    new xdr.ScSpecUdtStructV0({
      doc: "",
      lib: "",
      name: "Terms",
      fields: fields.map(
        (name) =>
          new xdr.ScSpecUdtStructFieldV0({
            doc: "",
            name,
            type: xdr.ScSpecTypeDef.scSpecTypeU32(),
          }),
      ),
    }),
  ).toXDR();
  const name = Buffer.from("contractspecv0");
  const body = Buffer.concat([Buffer.from([name.length]), name, entry]);
  return Buffer.concat([
    Buffer.from([0, 0x61, 0x73, 0x6d, 1, 0, 0, 0, 0, ...leb128(body.length)]),
    body,
  ]);
}

describe("securityTermsShapeFromWasm", () => {
  const short = [
    "advance_ratio_bps",
    "attestation_interval",
    "cure_period",
    "default_rate",
    "grace_period",
    "grade_tolerance_bps",
    "inspection_interval",
    "margin_call_at",
    "margin_call_ratio_bps",
    "payment_term",
    "price_stale_after",
    "tolerance_bps",
  ];
  const extras = [
    "default_breach_at",
    "default_ratio_bps",
    "originator_fee_rate",
  ];

  it("tells the 15-field registry from the 12-field one", () => {
    expect(securityTermsShapeFromWasm(wasmWithTerms(short))).toBe("terms12");
    expect(
      securityTermsShapeFromWasm(wasmWithTerms([...short, ...extras])),
    ).toBe("terms15");
  });

  it("refuses any other Terms", () => {
    expect(() =>
      securityTermsShapeFromWasm(wasmWithTerms([...short, extras[0]!])),
    ).toThrow(/Unrecognised SecurityRegistry build/);
  });
});
