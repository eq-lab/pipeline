// spec: docs/product-specs/trustee-actions-security.md
type Kind = "id" | "hash" | "text" | "dec" | string[];
export interface AgentField {
  key: string;
  label: string;
  kind: Kind;
}

const DOC_KINDS = [
  "Ebl",
  "WarehouseReceipt",
  "Assay",
  "Insurance",
  "SupplyContract",
  "OfftakeContract",
  "NoticeOfAssignment",
  "LC",
  "Inspection",
  "LegalOpinion",
  "Perfection",
  "Proceeds",
  "Other",
];

const record: AgentField = { key: "record_id", label: "Record id", kind: "id" };
const f = (key: string, label: string, kind: Kind): AgentField => ({
  key,
  label,
  kind,
});

export const AGENT_ACTIONS = {
  register: {
    label: "Register a security record",
    fields: [
      f("lot_id", "Lot id", "id"),
      f("commodity", "Commodity", "text"),
      f("unit", "Unit", ["Dmt", "Mt", "Bbl", "Usd"]),
      f("protection", "Protection", [
        "EndorsedBl",
        "WarehousePledge",
        "CollateralManagement",
        "AssignedReceivable",
        "LcProceeds",
        "CashCover",
        "Prepayment",
        "InsuranceLossPayee",
      ]),
      f("perfection", "Perfection", [
        "Endorsement",
        "Registration",
        "NoticeAndAcknowledgment",
      ]),
      f("control_kind", "Control", [
        "Agent",
        "CollateralManager",
        "StockMonitor",
        "Bank",
      ]),
      f("control_reference", "Control reference", "text"),
      f("region", "Region", "text"),
      f("reference_quantity", "Reference quantity", "dec"),
      f("reference_grade", "Reference grade", "dec"),
      f("site_hash", "Site (text or sha256)", "hash"),
      f("release_condition", "Release condition (text or sha256)", "hash"),
      f("doc_kind", "First document kind", DOC_KINDS),
      f("doc_sha256", "First document (text or sha256)", "hash"),
    ],
  },
  perfect: {
    label: "Perfect a record",
    fields: [record, f("evidence_hash", "Evidence (text or sha256)", "hash")],
  },
  attest: { label: "Attest a record", fields: [record] },
  add_doc: {
    label: "Add a document",
    fields: [
      record,
      f("kind", "Document kind", DOC_KINDS),
      f("sha256", "Document (text or sha256)", "hash"),
    ],
  },
  handover: {
    label: "Hand over a record",
    fields: [
      f("from_record_id", "From record id", "id"),
      f("to_record_id", "To record id", "id"),
      f("evidence_hash", "Evidence (text or sha256)", "hash"),
    ],
  },
  release: {
    label: "Release a record",
    fields: [record, f("reason_hash", "Reason (text or sha256)", "hash")],
  },
  pay_down: {
    label: "Pay down a record",
    fields: [
      record,
      f("new_quantity", "New quantity", "dec"),
      f("evidence_hash", "Evidence (text or sha256)", "hash"),
    ],
  },
  start_enforcement: { label: "Start enforcement", fields: [record] },
  mark_enforced: {
    label: "Mark a record enforced",
    fields: [record, f("proceeds_hash", "Proceeds (text or sha256)", "hash")],
  },
  report_mandate_breach: {
    label: "Report a mandate breach",
    fields: [f("evidence_hash", "Evidence (text or sha256)", "hash")],
  },
} satisfies Record<string, { label: string; fields: AgentField[] }>;

export type AgentType = keyof typeof AGENT_ACTIONS;

const HEX64 = /^[0-9a-f]{64}$/;

export type Hasher = (text: string) => Promise<string>;

export function agentFieldError(
  fields: AgentField[],
  values: Record<string, string>,
): string | null {
  for (const field of fields) {
    const v = (values[field.key] ?? "").trim();
    if (v === "") return `Fill in ${field.label.toLowerCase()}.`;
    if (field.kind === "id" && !/^\d+$/.test(v)) {
      return `${field.label} must be a whole number.`;
    }
    if (field.kind === "dec" && !/^\d+(\.\d{1,7})?$/.test(v)) {
      return `${field.label} must be a decimal with at most 7 places.`;
    }
  }
  return null;
}

export async function agentParams(
  type: AgentType,
  loanId: number,
  values: Record<string, string>,
  hash: Hasher,
): Promise<Record<string, unknown>> {
  const out: Record<string, unknown> = {};
  for (const field of AGENT_ACTIONS[type].fields) {
    const v = (values[field.key] ?? "").trim();
    out[field.key] =
      field.kind === "id"
        ? Number(v)
        : field.kind === "hash" && !HEX64.test(v)
          ? await hash(v)
          : v;
  }
  if (type === "report_mandate_breach") return { loan_id: loanId, ...out };
  if (type !== "register") return out;
  return {
    loan_id: loanId,
    lot_id: out.lot_id,
    record: {
      commodity: out.commodity,
      unit: out.unit,
      protection: out.protection,
      perfection: out.perfection,
      control: { kind: out.control_kind, reference: out.control_reference },
      region: out.region,
      reference_quantity: out.reference_quantity,
      reference_grade: out.reference_grade,
      site_hash: out.site_hash,
      release_condition: out.release_condition,
      docs: [{ kind: out.doc_kind, sha256: out.doc_sha256 }],
    },
  };
}
