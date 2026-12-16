// spec: docs/frontend/trustee-flows.md#roles-and-menu-by-role-2797
import { describe, expect, it } from "vitest";
import { navItemsFor } from "./nav";

const paths = (roles: string[]) => navItemsFor(roles).map((i) => i.path);

describe("navItemsFor", () => {
  it("shows an originator-only session Origination and nothing else", () => {
    expect(paths(["staff", "originator"])).toEqual(["/origination"]);
  });

  it("keeps the full menu once the session also holds a signing role", () => {
    expect(paths(["staff", "originator", "risk_council"])).toContain("/loans");
    expect(paths(["staff", "trustee"])).toContain("/origination");
  });
});
