// spec: docs/frontend/trustee-flows.md#security-records-card
import { describe, it, expect } from "vitest";
import type {
  LoanSecurityRecord,
  LoanSecurityResponse,
} from "@/api/useLoanSecurity";
import {
  buildSecurityRecords,
  formatActor,
  formatDecimal7,
  formatQuantity,
  formatVariance,
} from "./-loanSecurityRecords";
import { COUNTED_QTY_NOTE } from "@/lib/securityInspections";
import { securityResult } from "./-riskCouncilFixtures";

const T0 = String(Date.UTC(2026, 5, 1) / 1000);
const T1 = String(Date.UTC(2026, 5, 10) / 1000);
const ADDR = "GABCDEFGHIJKLMNOPQRSTUVWXYZ234567ABCDEFGHIJKLMNOPQRSTUVW";

const GOODS: LoanSecurityRecord = {
  record_id: "7",
  lot_id: "3",
  protection: "warehouse_receipt",
  commodity: "Copper Cathode",
  unit: "MT",
  status: "Active",
  open: true,
  reference_quantity: "1250.0000000",
  attested_by: ADDR,
  attested_at: T0,
  counts_toward_value: true,
  attestation_stale: false,
  inspection_stale: null,
  mark_stale: false,
  flagged_by: null,
  mark: { value_per_unit: "9500.5000000", at: T1, benchmark: "LME Copper" },
  valuation: {
    counted_quantity: "1200.0000000",
    value_per_unit: "9500.5000000",
    mark_at: T1,
    value: "11400600.000000",
    stale: false,
    flagged: false,
  },
  inspections: [
    {
      inspection_id: "11",
      kind: "periodic",
      inspected_at: T0,
      quantity: "1200.0000000",
      grade: "98.5000000",
      entered_by: ADDR,
      entered_at: T0,
      approved_by: ADDR,
      approved_at: T1,
      variance_reference_bps: 120,
      variance_previous_bps: null,
      variance_grade_bps: 0,
      flagged: true,
      resolution: "pending",
      is_lot_latest: true,
      complete: true,
    },
  ],
};

function withRecords(records: LoanSecurityRecord[] | undefined) {
  const base = securityResult();
  const data: LoanSecurityResponse = { ...base.data, records };
  return securityResult({ data });
}

describe("formatDecimal7", () => {
  it("groups and trims a 7-decimal string", () => {
    expect(formatDecimal7("1250.0000000")).toBe("1,250");
    expect(formatDecimal7("12.5000000")).toBe("12.5");
    expect(formatDecimal7("0.5000000")).toBe("0.5");
    expect(formatDecimal7("-3.1000000")).toBe("-3.1");
    expect(formatDecimal7("1234567")).toBe("1,234,567");
  });

  it("dashes anything that is not a decimal string", () => {
    expect(formatDecimal7("1e5")).toBe("—");
    expect(formatDecimal7(null)).toBe("—");
    expect(formatDecimal7(12)).toBe("—");
    expect(formatDecimal7("")).toBe("—");
  });
});

describe("formatQuantity / formatVariance / formatActor", () => {
  it("appends the unit only when present and the value is served", () => {
    expect(formatQuantity("1250.0000000", "MT")).toBe("1,250 MT");
    expect(formatQuantity("1250.0000000", null)).toBe("1,250");
    expect(formatQuantity(null, "MT")).toBe("—");
  });

  it("formats variances in bps", () => {
    expect(formatVariance(120)).toBe("120 bps");
    expect(formatVariance(null)).toBe("—");
    expect(formatVariance("120")).toBe("—");
  });

  it("splits an actor into address and date", () => {
    expect(formatActor(ADDR, T0)).toEqual({
      address: ADDR,
      date: "1 Jun 2026",
    });
    expect(formatActor(null, undefined)).toEqual({ address: null, date: "—" });
  });
});

describe("buildSecurityRecords", () => {
  it("is hidden when the summary card is not ready", () => {
    expect(
      buildSecurityRecords(
        securityResult({ data: undefined, notConfigured: true }),
      ).state,
    ).toBe("hidden");
    expect(
      buildSecurityRecords(securityResult({ data: undefined, isLoading: true }))
        .state,
    ).toBe("hidden");
    expect(
      buildSecurityRecords(
        securityResult({ data: undefined, error: new Error("x") }),
      ).state,
    ).toBe("hidden");
    expect(
      buildSecurityRecords(securityResult({ data: { terms: null } })).state,
    ).toBe("hidden");
  });

  it("is empty for [] and for a missing records field", () => {
    expect(buildSecurityRecords(withRecords([])).state).toBe("empty");
    expect(buildSecurityRecords(withRecords(undefined)).state).toBe("empty");
  });

  it("keeps the served order", () => {
    const view = buildSecurityRecords(
      withRecords([{ record_id: "9" }, { record_id: "2" }]),
    );
    expect(view.state).toBe("ready");
    expect(view.records.map((r) => r.recordId)).toEqual(["9", "2"]);
  });

  it("maps a goods record from the spec shape", () => {
    const [record] = buildSecurityRecords(withRecords([GOODS])).records;
    expect(record?.title).toBe("Record #7 · warehouse_receipt");
    expect(record?.status).toBe("Active");
    expect(record?.rows).toEqual([
      { label: "Commodity", value: "Copper Cathode" },
      { label: "Document quantity", value: "1,250 MT" },
      { label: "Counted quantity", value: "1,200 MT" },
      {
        label: "Latest inspection",
        value: "—",
        note: COUNTED_QTY_NOTE,
      },
      { label: "Value", value: "$11,400,600" },
      { label: "Price", value: "LME Copper · $9,500.5 per MT" },
      { label: "Price updated", value: "10 Jun 2026" },
      { label: "Suggested price", value: "—" },
      { label: "Move vs suggestion", value: "—" },
      { label: "Mark due", value: "—" },
      { label: "Mark due at", value: "—" },
      { label: "Attested", value: "1 Jun 2026" },
    ]);
    expect(record?.attestedBy).toBe(ADDR);
    expect(record?.chips).toEqual([]);
  });

  it("dashes price, counted quantity and value for a cash-cover record", () => {
    const [record] = buildSecurityRecords(
      withRecords([
        {
          record_id: "1",
          protection: "cash_cover",
          mark: null,
          valuation: null,
          counts_toward_value: false,
        },
      ]),
    ).records;
    const value = (label: string) =>
      record?.rows.find((r) => r.label === label)?.value;
    expect(value("Price")).toBe("—");
    expect(value("Counted quantity")).toBe("—");
    expect(value("Value")).toBe("—");
    expect(record?.chips).toEqual([{ label: "Not counted", tone: "neutral" }]);
  });

  it("shows each chip only on the exact served flag", () => {
    const chips = (r: LoanSecurityRecord) =>
      buildSecurityRecords(withRecords([r])).records[0]?.chips.map(
        (c) => c.label,
      );
    expect(
      chips({
        flagged_by: ADDR,
        attestation_stale: true,
        inspection_stale: true,
        mark_stale: true,
        open: false,
      }),
    ).toEqual([
      "Flagged",
      "Attestation stale",
      "Inspection stale",
      "Price stale",
      "Closed",
    ]);
    expect(chips({ valuation: { flagged: true, stale: true } })).toEqual([
      "Flagged",
      "Price stale",
    ]);
    expect(
      chips({
        attestation_stale: null,
        inspection_stale: null,
        mark_stale: null,
        counts_toward_value: true,
      }),
    ).toEqual([]);
  });

  it("maps inspections: approved, awaiting, none, variances, flag, latest", () => {
    const [inspection] =
      buildSecurityRecords(withRecords([GOODS])).records[0]?.inspections ?? [];
    expect(inspection).toMatchObject({
      id: "11",
      kind: "periodic",
      inspected: "1 Jun 2026",
      quantity: "1,200 MT",
      grade: "98.5",
      entered: { address: ADDR, date: "1 Jun 2026" },
      approved: { address: ADDR, date: "10 Jun 2026" },
      varianceReference: "120 bps",
      variancePrevious: "—",
      varianceGrade: "0 bps",
      flagged: true,
      resolution: "pending",
      latest: true,
    });
    const approvedOf = (i: object) =>
      buildSecurityRecords(withRecords([{ inspections: [i] }])).records[0]
        ?.inspections[0]?.approved;
    expect(approvedOf({ approved_by: null, complete: true })).toBe("awaiting");
    expect(approvedOf({ approved_by: null })).toBe("awaiting");
    expect(approvedOf({ approved_by: null, complete: false })).toBeNull();
  });

  it("never marks an inspection awaiting on a chain without inspection approval (EVM)", () => {
    const base = withRecords([
      { inspections: [{ approved_by: null, complete: true }] },
    ]);
    const evm = securityResult({
      data: { ...base.data, inspection_approval: false },
    });
    const inspection = buildSecurityRecords(evm).records[0]?.inspections[0];
    expect(inspection?.approved).toBeNull();
    expect(inspection?.awaitingApproval).toBe(false);
    const stellar = securityResult({
      data: { ...base.data, inspection_approval: true },
    });
    expect(
      buildSecurityRecords(stellar).records[0]?.inspections[0]?.approved,
    ).toBe("awaiting");
  });

  it("does not throw on an empty record or inspection", () => {
    expect(() =>
      buildSecurityRecords(withRecords([{ inspections: [{}] }, {}])),
    ).not.toThrow();
    const [record] = buildSecurityRecords(withRecords([{}])).records;
    expect(record?.title).toBe("Record #— · —");
  });
});

describe("buildSecurityRecords mark suggestions (#1859)", () => {
  const SUGGESTED: LoanSecurityRecord = {
    ...GOODS,
    suggested_mark: {
      value_per_unit: "9600.0000000",
      benchmark: "LME_Cu",
      report_hash: "ab".repeat(32),
    },
    suggestion_status: "ok",
    move_bps: 105,
    mark_due: true,
    mark_due_reasons: ["age", "moved"],
    mark_due_at: T1,
  };

  function view(record: LoanSecurityRecord) {
    return buildSecurityRecords(withRecords([record])).records[0]!;
  }

  function row(record: LoanSecurityRecord, label: string) {
    return view(record).rows.find((r) => r.label === label)?.value;
  }

  it("shows the served suggestion, move, reasons and due date verbatim", () => {
    expect(row(SUGGESTED, "Suggested price")).toBe("LME_Cu · $9,600 per MT");
    expect(row(SUGGESTED, "Move vs suggestion")).toBe("105 bps");
    expect(row(SUGGESTED, "Mark due")).toBe(
      "Mark is older than the maximum age, Suggested price moved beyond the threshold",
    );
    expect(row(SUGGESTED, "Mark due at")).toBe("10 Jun 2026");
    expect(view(SUGGESTED).chips).toContainEqual({
      label: "Mark due",
      tone: "attention",
    });
  });

  it("builds the revalue seed from the served suggestion", () => {
    expect(view(SUGGESTED).revalue).toEqual({
      recordId: 7,
      title: "Record #7 · warehouse_receipt",
      suggestedValue: "9600.0000000",
      suggestedBenchmark: "LME_Cu",
      suggestedHash: "ab".repeat(32),
      currentBenchmark: "LME Copper",
    });
  });

  it("shows the status text instead of a price when the suggestion is not ok", () => {
    const record = {
      ...SUGGESTED,
      suggested_mark: null,
      suggestion_status: "no_price",
    };
    expect(row(record, "Suggested price")).toBe("No recent price is available");
    expect(view(record).revalue?.suggestedHash).toBeNull();
  });

  it("dashes everything for an unmapped record and keeps the seed empty", () => {
    const record = {
      ...GOODS,
      suggested_mark: null,
      suggestion_status: "unmapped",
      mark_due: null,
    };
    expect(row(record, "Suggested price")).toBe(
      "No price source is configured for this commodity",
    );
    expect(row(record, "Mark due")).toBe("—");
    expect(view(record).revalue?.suggestedValue).toBeNull();
  });

  it("offers no revalue seed for closed or non-goods records", () => {
    expect(view({ ...SUGGESTED, open: false }).revalue).toBeNull();
    expect(
      view({ record_id: "1", protection: "cash_cover", open: true }).revalue,
    ).toBeNull();
  });
});

describe("buildSecurityRecords inspections (#1857)", () => {
  const GOODS_OPEN: LoanSecurityRecord = {
    ...GOODS,
    protection: "WarehousePledge",
    region: "Santos",
    site_hash: "ab".repeat(32),
    reference_grade: "97.2500000",
    lot: {
      latest_inspection_id: "11",
      latest_quantity: "1200.0000000",
      latest_inspected_at: T0,
    },
    inspections: [
      {
        inspection_id: "12",
        inspector: ADDR,
        certificate_no: "C-9",
        entered_by: ADDR,
        approved_by: null,
        complete: true,
      },
    ],
  };

  it("maps the new inspection row fields verbatim", () => {
    const [row] =
      buildSecurityRecords(withRecords([GOODS_OPEN])).records[0]?.inspections ??
      [];
    expect(row).toMatchObject({
      inspectionId: 12,
      inspector: ADDR,
      certificateNo: "C-9",
      enteredBy: ADDR,
      awaitingApproval: true,
    });
  });

  it("dashes unserved fields and never marks an incomplete row awaiting", () => {
    const [row] =
      buildSecurityRecords(
        withRecords([
          { inspections: [{ approved_by: null, complete: false }] },
        ]),
      ).records[0]?.inspections ?? [];
    expect(row).toMatchObject({
      inspectionId: null,
      inspector: null,
      certificateNo: "—",
      enteredBy: null,
      awaitingApproval: false,
    });
  });

  it("builds the latest inspection row from the lot, or a dash", () => {
    const row = (record: LoanSecurityRecord) =>
      buildSecurityRecords(withRecords([record])).records[0]?.rows.find(
        (r) => r.label === "Latest inspection",
      );
    expect(row(GOODS_OPEN)?.value).toBe(
      "1,200 MT · Inspection #11 · 1 Jun 2026",
    );
    expect(row(GOODS_OPEN)?.note).toMatch(/smaller of the document quantity/);
    expect(row({ ...GOODS_OPEN, lot: null })?.value).toBe("—");
  });

  it("offers the enter form for an inspectable goods record only", () => {
    const [open] = buildSecurityRecords(withRecords([GOODS_OPEN])).records;
    expect(open?.inspect?.seed).toMatchObject({
      recordId: 7,
      unit: "MT",
      region: "Santos",
      siteHash: "ab".repeat(32),
    });
    expect(open?.inspect?.rows).toEqual([
      { label: "Commodity", value: "Copper Cathode" },
      { label: "Document quantity", value: "1,250 MT" },
      { label: "Reference grade", value: "97.25" },
    ]);
    const [cash] = buildSecurityRecords(
      withRecords([{ ...GOODS_OPEN, protection: "CashCover" }]),
    ).records;
    expect(cash?.inspect).toBeNull();
  });

  it("shows the open flag only when flagged_by is served", () => {
    const flag = (flagged_by: string | null) =>
      buildSecurityRecords(withRecords([{ ...GOODS_OPEN, flagged_by }]))
        .records[0]?.openFlag;
    expect(flag("12")).toEqual({ inspectionId: "12" });
    expect(flag(null)).toBeNull();
  });

  it("serves the panel, paused flag and tolerances", () => {
    const view = (data: LoanSecurityResponse) =>
      buildSecurityRecords(securityResult({ data }));
    expect(view({ records: [], inspectors: [ADDR] }).panel).toEqual([ADDR]);
    expect(view({ records: [], inspectors: [] }).panel).toEqual([]);
    expect(view({ records: [] }).panel).toBeNull();
    expect(view({ records: [], paused: true }).paused).toBe(true);
    expect(view({ records: [] }).paused).toBe(false);
    expect(
      view({
        records: [],
        terms: { tolerance_bps: 100, grade_tolerance_bps: 50 },
      }).tolerances,
    ).toEqual({ quantity: "100 bps", grade: "50 bps" });
    expect(view({ records: [] }).tolerances).toEqual({
      quantity: "—",
      grade: "—",
    });
  });

  it("never throws on a partial inspection", () => {
    expect(() =>
      buildSecurityRecords(
        withRecords([{ ...GOODS_OPEN, lot: {}, inspections: [{}] }]),
      ),
    ).not.toThrow();
  });
});
