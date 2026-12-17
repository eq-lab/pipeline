/**
 * Typed wrappers around the backend email-auth endpoints (#2710).
 *
 * spec: docs/frontend/trustee-flows.md#auth-endpoint-wrappers-apiauthts
 */
import { apiFetch } from "./client";

export interface TokenResponse {
  token: string;
  expiresIn: number;
}

async function postForToken(
  path: string,
  body: Record<string, string>,
): Promise<TokenResponse> {
  const response = await apiFetch<{ token: string; expires_in: number }>(path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  return { token: response.token, expiresIn: response.expires_in };
}

export function postEmailLogin(
  email: string,
  password: string,
): Promise<TokenResponse> {
  return postForToken("/v1/auth/login", { email, password });
}

export function postVerifyOtp(
  email: string,
  code: string,
): Promise<TokenResponse> {
  return postForToken("/v1/auth/verify-otp", { email, code });
}

export async function postTrusteeCode(email: string): Promise<void> {
  await apiFetch("/v1/auth/trustee/code", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email }),
  });
}

export async function postTrusteePassword(
  email: string,
  code: string,
  password: string,
): Promise<void> {
  await apiFetch("/v1/auth/trustee/password", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email, code, password }),
  });
}

export interface AuthMe {
  roles: string[];
  roleVaults: Record<string, string[]>;
}

export async function getAuthMe(): Promise<AuthMe> {
  const me = await apiFetch<{
    roles: string[];
    role_vaults?: Record<string, string[]>;
  }>("/v1/auth/me");
  return { roles: me.roles, roleVaults: me.role_vaults ?? {} };
}
