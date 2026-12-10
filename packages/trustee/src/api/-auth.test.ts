import { describe, it, expect, vi, beforeEach } from "vitest";
import { postEmailLogin } from "./auth";

const mockApiFetch = vi.fn();
vi.mock("./client", () => ({
  apiFetch: (...args: unknown[]) => mockApiFetch(...args),
}));

beforeEach(() => {
  mockApiFetch.mockReset();
});

describe("postEmailLogin", () => {
  it("POSTs the credentials to /v1/auth/login and maps the response", async () => {
    mockApiFetch.mockResolvedValue({ token: "jwt", expires_in: 86400 });

    const result = await postEmailLogin("a@b.io", "pw");

    expect(mockApiFetch).toHaveBeenCalledWith(
      "/v1/auth/login",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({ email: "a@b.io", password: "pw" }),
      }),
    );
    expect(result).toEqual({ token: "jwt", expiresIn: 86400 });
  });
});
