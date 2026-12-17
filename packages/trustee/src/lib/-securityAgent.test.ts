// spec: docs/frontend/trustee-flows.md#security-agent-actions
import { describe, expect, it } from "vitest";
import { accessState } from "./securityMarks";
import {
  EMPTY_AGENT_FORM,
  agentFormError,
  buildAgentCall,
  type SecurityAgentForm,
} from "./securityAgent";

const HASH = "ab".repeat(32);
const form = (over: Partial<SecurityAgentForm> = {}): SecurityAgentForm => ({
  ...EMPTY_AGENT_FORM,
  ...over,
});

describe("security agent form", () => {
  it("gates each button on can_call: only an immediate caller is allowed", () => {
    expect(accessState(undefined)).toBe("checking");
    expect(accessState({ immediate: true, delay: 0 })).toBe("ok");
    expect(accessState({ immediate: false, delay: 86400 })).toBe("no-role");
  });

  it("lets a delayed role through only where the write path schedules (EVM)", () => {
    expect(accessState({ immediate: false, delay: 86400 }, true)).toBe("ok");
    expect(accessState({ immediate: false, delay: 0 }, true)).toBe("no-role");
  });

  it("asks for a record id and a sha256 before a hash action", () => {
    expect(agentFormError("perfect", form())).toMatch(/record id/);
    expect(agentFormError("perfect", form({ recordId: "3" }))).toMatch(
      /sha256/,
    );
    expect(
      agentFormError("perfect", form({ recordId: "3", hash: HASH })),
    ).toBeNull();
    expect(agentFormError("attest", form({ recordId: "3" }))).toBeNull();
  });

  it("builds the call from the form", () => {
    expect(
      buildAgentCall(
        "handover",
        form({ recordId: "1", toRecordId: "2", hash: HASH }),
        9,
      ),
    ).toEqual({
      fn: "handover",
      fromRecordId: 1,
      toRecordId: 2,
      evidenceHash: HASH,
    });
    expect(
      buildAgentCall("report_mandate_breach", form({ hash: HASH }), 9),
    ).toEqual({
      fn: "report_mandate_breach",
      loanId: 9,
      evidenceHash: HASH,
    });
  });

  it("registers a new lot with lot_id 0 and one document", () => {
    const record = {
      ...EMPTY_AGENT_FORM.record,
      commodity: "Gold",
      quantity: "1.5",
      region: "CH",
      controlReference: "CM",
      siteHash: HASH,
      releaseCondition: HASH,
      docHash: HASH,
    };
    expect(agentFormError("register", form({ record }))).toBeNull();
    const call = buildAgentCall("register", form({ record }), 9);
    expect(call).toMatchObject({ fn: "register", loanId: 9, lotId: 0 });
    expect(call.fn === "register" && call.record.referenceQuantity).toBe("1.5");
    expect(call.fn === "register" && call.record.docs).toEqual([
      { kind: "WarehouseReceipt", sha256: HASH },
    ]);
  });
});
