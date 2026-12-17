// spec: docs/frontend/trustee-flows.md#auth-endpoint-wrappers-apiauthts
import { describe, it, expect, vi, beforeEach } from "vitest";
import { getAuthMe, postEmailLogin, postVerifyOtp } from "./auth";

const mockApiFetch = vi.fn();
vi.mock("./client", () => ({
  apiFetch: (...args: unknown[]) => mockApiFetch(...args),
}));

beforeEach(() => {
  mockApiFetch.mockReset();
});

describe("auth wrappers", () => {
  it.each([
    [
      "postEmailLogin",
      postEmailLogin,
      "/v1/auth/login",
      { email: "a@b.c", password: "pw" },
    ],
    [
      "postVerifyOtp",
      postVerifyOtp,
      "/v1/auth/verify-otp",
      { email: "a@b.c", code: "123456" },
    ],
  ] as const)("%s posts JSON and maps the token", async (_, fn, path, body) => {
    mockApiFetch.mockResolvedValue({ token: "jwt", expires_in: 86400 });

    const result = await fn(...(Object.values(body) as [string, string]));

    expect(mockApiFetch).toHaveBeenCalledWith(path, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    expect(result).toEqual({ token: "jwt", expiresIn: 86400 });
  });

  it("getAuthMe reads the roles in force and their vaults from /v1/auth/me", async () => {
    mockApiFetch.mockResolvedValue({
      sub: "x",
      roles: ["trustee"],
      role_vaults: { trustee: ["GA"] },
    });
    expect(await getAuthMe()).toEqual({
      roles: ["trustee"],
      roleVaults: { trustee: ["GA"] },
    });
    expect(mockApiFetch).toHaveBeenCalledWith("/v1/auth/me");
  });
});
