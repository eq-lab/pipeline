// spec: docs/frontend/trustee-flows.md#security-agent-actions
import type {
  NewSecurityRecordInput,
  SecurityAgentCall,
  SecurityAgentFn,
} from "@pipeline/wallet-connect";
import { toUserError, type UserFacingError } from "@/utils/userError";
import { amErrorCode } from "./accessManagerAction";
import { SECURITY_REGISTRY_ERROR_NAMES } from "./securityInspections";

export const SECURITY_AGENT_ACTIONS: ReadonlyArray<{
  fn: SecurityAgentFn;
  label: string;
}> = [
  { fn: "register", label: "Register a record" },
  { fn: "perfect", label: "Perfect" },
  { fn: "handover", label: "Hand over" },
  { fn: "attest", label: "Confirm (attest)" },
  { fn: "add_doc", label: "Attach a document" },
  { fn: "release", label: "Release" },
  { fn: "report_mandate_breach", label: "Report a mandate breach" },
  { fn: "start_enforcement", label: "Start enforcement" },
  { fn: "mark_enforced", label: "Mark enforced" },
];

export const SECURITY_AGENT_NO_ROLE =
  "This wallet is not allowed to act as the Security agent. The section is read-only.";
export const RELEASE_HELP =
  "Release works only while the record is pending, for insurance, at zero outstanding, or when LTV without the record stays at or below the advance ratio. Otherwise it needs the Risk Council's release with consent.";

export interface SecurityAgentForm {
  recordId: string;
  toRecordId: string;
  lotId: string;
  hash: string;
  docKind: string;
  record: Omit<NewSecurityRecordInput, "docs" | "referenceQuantity"> & {
    quantity: string;
    docKind: string;
    docHash: string;
  };
}

export const EMPTY_AGENT_FORM: SecurityAgentForm = {
  recordId: "",
  toRecordId: "",
  lotId: "0",
  hash: "",
  docKind: "Other",
  record: {
    protection: "WarehousePledge",
    commodity: "",
    unit: "Mt",
    quantity: "",
    referenceGrade: "0",
    region: "",
    siteHash: "",
    controlKind: "CollateralManager",
    controlReference: "",
    perfection: "Registration",
    releaseCondition: "",
    docKind: "WarehouseReceipt",
    docHash: "",
  },
};

const ID = /^\d{1,10}$/;
const HASH = /^[0-9a-f]{64}$/;

export const HASH_ERROR =
  "Enter the sha256 as 64 hex characters, or pick a file.";

export function agentFormError(
  fn: SecurityAgentFn,
  form: SecurityAgentForm,
  decimals = 7,
): string | null {
  const id = (value: string, what: string) =>
    ID.test(value.trim()) ? null : `Enter ${what}.`;
  const hash = (value: string) => (HASH.test(value.trim()) ? null : HASH_ERROR);
  const r = form.record;
  switch (fn) {
    case "register":
      return (
        id(form.lotId, "the lot id (0 for a new lot)") ??
        (r.commodity.trim() === "" ? "Enter the commodity." : null) ??
        (new RegExp(`^\\d+(\\.\\d{1,${decimals}})?$`).test(r.quantity.trim())
          ? null
          : `Enter the reference quantity (at most ${decimals} decimals).`) ??
        (r.region.trim() === "" ? "Enter the region." : null) ??
        (r.controlReference.trim() === ""
          ? "Enter the control reference."
          : null) ??
        hash(r.siteHash) ??
        hash(r.releaseCondition) ??
        hash(r.docHash)
      );
    case "handover":
      return (
        id(form.recordId, "the record to hand over from") ??
        id(form.toRecordId, "the record to hand over to") ??
        hash(form.hash)
      );
    case "report_mandate_breach":
      return hash(form.hash);
    case "attest":
    case "start_enforcement":
      return id(form.recordId, "the record id");
    default:
      return id(form.recordId, "the record id") ?? hash(form.hash);
  }
}

export const SECURITY_AGENT_ERROR_COPY: Record<string, string> = {
  "1": "This record does not exist on-chain.",
  "2": "This lot does not exist on this loan.",
  "9": "This loan is closed.",
  "11": "The record belongs to another lot.",
  "12": "This record's status does not allow this action.",
  "13": "This record already holds the maximum number of documents.",
  "14": "This loan has no security terms yet. Set them first.",
  "19": "Releasing this record would push LTV above the advance ratio. It needs the Risk Council's release with consent.",
  "23": "This wallet is not allowed to act as the Security agent.",
};

export function securityAgentErrorCopy(
  err: unknown,
  fallback: string,
): UserFacingError {
  const mapped = toUserError(err, fallback);
  if (/^You cancelled the transaction/.test(mapped.message)) return mapped;
  const code = amErrorCode(mapped.details);
  const name = code == null ? undefined : SECURITY_REGISTRY_ERROR_NAMES[code];
  if (code == null || name == null) return mapped;
  const copy = SECURITY_AGENT_ERROR_COPY[code];
  return {
    message:
      copy == null
        ? `SecurityRegistry error ${name} (#${code}).`
        : `${copy} (${name})`,
    details: mapped.details,
    isSpecific: true,
  };
}

export function buildAgentCall(
  fn: SecurityAgentFn,
  form: SecurityAgentForm,
  loanId: number,
): SecurityAgentCall {
  const recordId = Number(form.recordId);
  const hash = form.hash.trim();
  const r = form.record;
  switch (fn) {
    case "register": {
      const { quantity, docKind, docHash, ...rest } = r;
      return {
        fn,
        loanId,
        lotId: Number(form.lotId),
        record: {
          ...rest,
          referenceQuantity: quantity.trim(),
          docs: [
            {
              kind: docKind as NewSecurityRecordInput["docs"][number]["kind"],
              sha256: docHash.trim(),
            },
          ],
        },
      };
    }
    case "perfect":
      return { fn, recordId, evidenceHash: hash };
    case "handover":
      return {
        fn,
        fromRecordId: recordId,
        toRecordId: Number(form.toRecordId),
        evidenceHash: hash,
      };
    case "attest":
    case "start_enforcement":
      return { fn, recordId };
    case "add_doc":
      return {
        fn,
        recordId,
        kind: form.docKind as NewSecurityRecordInput["docs"][number]["kind"],
        sha256: hash,
      };
    case "release":
      return { fn, recordId, reasonHash: hash };
    case "report_mandate_breach":
      return { fn, loanId, evidenceHash: hash };
    case "mark_enforced":
      return { fn, recordId, proceedsHash: hash };
  }
}
