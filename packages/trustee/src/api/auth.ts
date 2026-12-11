/**
 * Typed wrappers around the backend email-auth endpoints.
 *
 * spec: docs/frontend/trustee-flows.md#auth-endpoint-wrappers-apiauthts
 */
import { apiFetch } from "./client";

export interface VerifyResponse {
  /** Signed JWT to send as `Authorization: Bearer <token>`. */
  token: string;
  /** Token lifetime in seconds (24h = 86400). */
  expiresIn: number;
}

export async function postEmailLogin(
  email: string,
  password: string,
): Promise<VerifyResponse> {
  const response = await apiFetch<{ token: string; expires_in: number }>(
    "/v1/auth/login",
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email, password }),
    },
  );
  return { token: response.token, expiresIn: response.expires_in };
}

export async function getAuthRoles(token?: string): Promise<string[]> {
  const me = await apiFetch<{ roles: string[] }>(
    "/v1/auth/me",
    token ? { headers: { Authorization: `Bearer ${token}` } } : undefined,
  );
  return me.roles;
}
