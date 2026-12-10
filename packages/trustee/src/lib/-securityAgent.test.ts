import { describe, expect, it } from "vitest";
import { AGENT_ACTIONS, agentFieldError, agentParams } from "./securityAgent";

const HEX = "ab".repeat(32);
const hash = async (t: string) => `h(${t})`;

describe("security agent params", () => {
  it("perfect sends a number id and hashes text evidence, keeping a sha256", async () => {
    const v = { record_id: "4", evidence_hash: "inspected" };
    expect(await agentParams("perfect", 1, v, hash)).toEqual({
      record_id: 4,
      evidence_hash: "h(inspected)",
    });
    expect(
      (await agentParams("perfect", 1, { ...v, evidence_hash: HEX }, hash))
        .evidence_hash,
    ).toBe(HEX);
  });

  it("register nests the record, control and first document", async () => {
    const v: Record<string, string> = {};
    for (const f of AGENT_ACTIONS.register.fields) {
      v[f.key] = Array.isArray(f.kind)
        ? (f.kind[0] ?? "")
        : f.kind === "id"
          ? "0"
          : "1";
    }
    const p = await agentParams("register", 9, v, hash);
    expect(p.loan_id).toBe(9);
    expect(p.record).toMatchObject({
      control: { kind: "Agent", reference: "1" },
      docs: [{ kind: "Ebl", sha256: "h(1)" }],
    });
    expect(agentFieldError(AGENT_ACTIONS.register.fields, v)).toBeNull();
    expect(agentFieldError(AGENT_ACTIONS.register.fields, {})).not.toBeNull();
  });
});
