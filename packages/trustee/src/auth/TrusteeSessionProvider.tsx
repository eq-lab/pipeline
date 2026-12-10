/**
 * TrusteeSessionProvider — email sign-in and `useTrusteeSession()`.
 *
 * spec: docs/frontend/trustee-flows.md#session--auth (email flow, error
 * taxonomy, no-navigation invariant, signOut).
 */
import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
} from "react";
import { ENV } from "@/lib/env";
import { getAuthRoles, postEmailLogin } from "@/api/auth";
import { ApiError } from "@/api/client";
import {
  useSessionState,
  setSession,
  setSessionStatus,
  type SessionState,
} from "./sessionStore";

export interface TrusteeSessionContextValue extends SessionState {
  signInWithEmail(email: string, password: string): Promise<void>;
  signOut(): void;
}

const NO_ROLE_MESSAGE =
  "Your account has no Pipeline role. Ask your administrator to add your email to a Fordefi role group.";
const ROLE_REFRESH_MS = 60_000;

function emailSignInError(err: unknown): string {
  if (isNotAuthorized(err)) return "Incorrect email or password.";
  if (err instanceof ApiError && err.message === "email_not_verified") {
    return "Verify your email first: finish signup with the code we emailed you.";
  }
  if (err instanceof ApiError && err.message === "account_suspended") {
    return "This account is suspended. Contact your administrator.";
  }
  if (err instanceof ApiError && err.status === 429) {
    return "Too many sign-in attempts. Try again in a minute.";
  }
  return "Could not reach the sign-in service. Please try again.";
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

export function TrusteeSessionProvider({
  children,
}: {
  children: React.ReactNode;
}) {
  const sessionState = useSessionState();

  const signInWithEmail = useCallback(
    async (email: string, password: string) => {
      setSessionStatus("connecting");
      try {
        const { token, expiresIn } = await postEmailLogin(email, password);
        const roles = await getAuthRoles(token);
        if (roles.length === 0) {
          setSessionStatus("unauthorized", NO_ROLE_MESSAGE);
          return;
        }
        setSession({
          token,
          address: email.trim().toLowerCase(),
          chainId: ENV.STELLAR_CHAIN_ID,
          expiresAt: Date.now() + expiresIn * 1000,
          kind: "email",
        });
      } catch (err) {
        setSessionStatus("unauthorized", emailSignInError(err));
      }
    },
    [],
  );

  useEffect(() => {
    if (sessionState.status !== "authenticated") return;
    const id = setInterval(() => {
      getAuthRoles().then(
        (roles) => {
          if (roles.length > 0) return;
          setSession(undefined);
          setSessionStatus("unauthorized", NO_ROLE_MESSAGE);
        },
        (err: unknown) => {
          if (isNotAuthorized(err)) setSession(undefined);
        },
      );
    }, ROLE_REFRESH_MS);
    return () => clearInterval(id);
  }, [sessionState.status]);

  const signOut = useCallback(() => setSession(undefined), []);

  const value: TrusteeSessionContextValue = {
    ...sessionState,
    signInWithEmail,
    signOut,
  };

  return (
    <TrusteeSessionContext.Provider value={value}>
      {children}
    </TrusteeSessionContext.Provider>
  );
}
