// spec: docs/frontend/trustee-flows.md#security-agent-actions
import { describe, it, expect } from "vitest";
import { StrKey, scValToNative } from "@stellar/stellar-sdk";
import {
  encodeSecurityAgentArgs,
  type NewSecurityRecordInput,
  type SecurityAgentCall,
} from "./securityRegistry";

const CALLER = StrKey.encodeEd25519PublicKey(Buffer.alloc(32, 7));
const HASH = "ab".repeat(32);
const RECORD: NewSecurityRecordInput = {
  protection: "WarehousePledge",
  commodity: "Gold",
  unit: "Mt",
  referenceQuantity: "1.5",
  referenceGrade: "0",
  region: "CH",
  siteHash: HASH,
  controlKind: "CollateralManager",
  controlReference: "CM-1",
  perfection: "Registration",
  releaseCondition: HASH,
  docs: [{ kind: "WarehouseReceipt", sha256: HASH }],
};

const native = (call: SecurityAgentCall) =>
  encodeSecurityAgentArgs(CALLER, call).map((v) => scValToNative(v));

describe("encodeSecurityAgentArgs", () => {
  it("puts the caller first and encodes register with the NewRecord map", () => {
    const [who, loanId, lotId, record] = native({
      fn: "register",
      loanId: 7,
      lotId: 0,
      record: RECORD,
    });
    expect(who).toBe(CALLER);
    expect([loanId, lotId]).toEqual([7, 0]);
    expect(record).toMatchObject({
      protection: ["WarehousePledge"],
      unit: ["Mt"],
      reference_quantity: 15_000_000n,
      control: { kind: ["CollateralManager"], reference: "CM-1" },
      perfection: ["Registration"],
    });
    expect(record.docs).toHaveLength(1);
  });

  it.each<[SecurityAgentCall, number]>([
    [{ fn: "perfect", recordId: 3, evidenceHash: HASH }, 3],
    [{ fn: "handover", fromRecordId: 1, toRecordId: 2, evidenceHash: HASH }, 4],
    [{ fn: "attest", recordId: 3 }, 2],
    [{ fn: "add_doc", recordId: 3, kind: "Assay", sha256: HASH }, 4],
    [{ fn: "release", recordId: 3, reasonHash: HASH }, 3],
    [{ fn: "report_mandate_breach", loanId: 3, evidenceHash: HASH }, 3],
    [{ fn: "start_enforcement", recordId: 3 }, 2],
    [{ fn: "mark_enforced", recordId: 3, proceedsHash: HASH }, 3],
  ])("encodes %j with %i args", (call, count) => {
    expect(encodeSecurityAgentArgs(CALLER, call)).toHaveLength(count);
  });

  it("rejects a malformed hash, doc kind and record id", () => {
    expect(() =>
      encodeSecurityAgentArgs(CALLER, {
        fn: "perfect",
        recordId: 1,
        evidenceHash: "xyz",
      }),
    ).toThrow(/evidenceHash/);
    expect(() =>
      native({
        fn: "add_doc",
        recordId: 1,
        kind: "Nope" as "Other",
        sha256: HASH,
      }),
    ).toThrow(/doc kind/);
    expect(() => native({ fn: "attest", recordId: -1 })).toThrow(/recordId/);
  });
});
