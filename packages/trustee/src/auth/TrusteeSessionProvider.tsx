/**
 * TrusteeSessionProvider — email sign-in, live roles from `/v1/auth/me`, and
 * `useTrusteeSession()`. A wallet never signs anyone in (#2710).
 *
 * spec: docs/frontend/trustee-flows.md#session--auth
 */
import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useState,
} from "react";
import { useEvmWallet } from "@pipeline/wallet-connect";
import { useStellarWallet } from "@/api/stellarWallet";
import { ENV } from "@/lib/env";
import {
  getAuthMe,
  postEmailLogin,
  postVerifyOtp,
  type TokenResponse,
} from "@/api/auth";
import { ApiError } from "@/api/client";
import {
  useSessionState,
  setSession,
  setSessionStatus,
  type SessionState,
} from "./sessionStore";

export const STAFF_ROLE = "staff";
const ROLE_REFRESH_MS = 60_000;

export interface TrusteeSessionContextValue extends SessionState {
  roles: string[] | undefined;
  roleVaults: Record<string, string[]>;
  rolesUnavailable: boolean;
  signIn(email: string, password: string): Promise<"verify-email" | void>;
  verifyEmail(email: string, code: string): Promise<void>;
  signOut(): void;
}

const TrusteeSessionContext = createContext<TrusteeSessionContextValue | null>(
  null,
);

export function useTrusteeSession(): TrusteeSessionContextValue {
  const ctx = useContext(TrusteeSessionContext);
  if (!ctx) {
    throw new Error(
      "useTrusteeSession() must be called within a TrusteeSessionProvider",
    );
  }
  return ctx;
}

function isNotAuthorized(err: unknown): boolean {
  return err instanceof Error && err.name === "ApiUnauthorizedError";
}

function signInError(err: unknown): string {
  if (isNotAuthorized(err)) return "Incorrect email or password.";
  if (err instanceof ApiError && err.message === "account_suspended") {
    return "This account is suspended. Contact your administrator.";
  }
  if (err instanceof ApiError && err.status === 429) {
    return "Too many sign-in attempts. Try again in a minute.";
  }
  return "Could not reach the sign-in service. Please try again.";
}

function store(email: string, { token, expiresIn }: TokenResponse): void {
  setSession({
    token,
    address: email.trim().toLowerCase(),
    chainId: ENV.STELLAR_CHAIN_ID,
    expiresAt: Date.now() + expiresIn * 1000,
  });
}

export function TrusteeSessionProvider({
  children,
}: {
  children: React.ReactNode;
}) {
  const sessionState = useSessionState();
  const evmWallet = useEvmWallet();
  const stellarWallet = useStellarWallet();
  const [roles, setRoles] = useState<string[] | undefined>(undefined);
  const [roleVaults, setRoleVaults] = useState<Record<string, string[]>>({});
  const [rolesUnavailable, setRolesUnavailable] = useState(false);
  const authenticated = sessionState.status === "authenticated";

  useEffect(() => {
    setRoles(undefined);
    setRoleVaults({});
    setRolesUnavailable(false);
    if (!authenticated) return;
    let live = true;
    const load = () =>
      getAuthMe().then(
        (next) => {
          if (!live) return;
          setRoles(next.roles);
          setRoleVaults(next.roleVaults);
          setRolesUnavailable(false);
        },
        (err: unknown) => {
          if (!live) return;
          if (isNotAuthorized(err)) setSession(undefined);
          else if (
            err instanceof ApiError &&
            err.message === "account_suspended"
          ) {
            setSession(undefined);
            setSessionStatus("unauthorized", signInError(err));
          } else setRolesUnavailable(true);
        },
      );
    void load();
    const id = setInterval(load, ROLE_REFRESH_MS);
    return () => {
      live = false;
      clearInterval(id);
    };
  }, [authenticated, sessionState.address]);

  const signIn = useCallback(async (email: string, password: string) => {
    setSessionStatus("connecting");
    try {
      store(email, await postEmailLogin(email, password));
    } catch (err) {
      if (err instanceof ApiError && err.message === "email_not_verified") {
        setSessionStatus("unauthenticated");
        return "verify-email" as const;
      }
      setSessionStatus("unauthorized", signInError(err));
    }
  }, []);

  const verifyEmail = useCallback(async (email: string, code: string) => {
    setSessionStatus("connecting");
    try {
      store(email, await postVerifyOtp(email, code));
    } catch (err) {
      setSessionStatus(
        "unauthorized",
        isNotAuthorized(err)
          ? "The code is wrong or has expired."
          : "Could not reach the sign-in service. Please try again.",
      );
    }
  }, []);

  const signOut = useCallback(() => {
    setSession(undefined);
    if (evmWallet.isConnected) evmWallet.disconnect();
    if (stellarWallet.isConnected) stellarWallet.disconnect();
  }, [evmWallet, stellarWallet]);

  const value: TrusteeSessionContextValue = {
    ...sessionState,
    roles,
    roleVaults,
    rolesUnavailable,
    signIn,
    verifyEmail,
    signOut,
  };

  return (
    <TrusteeSessionContext.Provider value={value}>
      {children}
    </TrusteeSessionContext.Provider>
  );
}
