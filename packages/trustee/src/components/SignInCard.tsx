import { useState, type ReactNode } from "react";
import { Button, TextField } from "@pipeline/ui";
import { LockIcon } from "@/components/LockIcon";
import { useTrusteeSession } from "@/auth/TrusteeSessionProvider";
import { postTrusteeCode, postTrusteePassword } from "@/api/auth";
import { ApiError } from "@/api/client";

/**
 * spec: docs/frontend/trustee-flows.md#sign-in-card-figma-node-417433891-frame-4174-31660-unauthenticated-overlay
 * (Figma → token mapping), docs/frontend/trustee-flows.md#session--auth.
 */
const CAPTION_CLASSNAME =
  "w-full text-center font-[family-name:var(--font-body)] text-[length:var(--text-pipeline-caption)] leading-[var(--text-pipeline-caption--line-height)] text-[color:var(--color-pipeline-ink-muted)]";
const BUTTON_CLASSNAME =
  "!w-full !min-w-0 !rounded-[var(--radius-pipeline-pill)]";

export function SessionCard({
  title,
  body,
  error,
  children,
  testId,
}: {
  title: string;
  body: string;
  error?: string;
  children: ReactNode;
  testId: string;
}) {
  return (
    <div
      className={[
        "flex w-[520px] max-w-full flex-col items-start gap-6 p-8",
        "rounded-[24px] border border-solid",
        "border-[color:var(--color-pipeline-line)]",
        "bg-[color:var(--color-pipeline-surface)]",
        "backdrop-blur-[16px]",
      ].join(" ")}
      data-testid={testId}
    >
      <div className="flex w-full flex-col items-center gap-3">
        <div
          className="flex size-14 shrink-0 items-center justify-center rounded-[28px] bg-[color:var(--color-pipeline-brand)]"
          aria-hidden="true"
        >
          <LockIcon className="text-[color:var(--color-pipeline-on-dark)]" />
        </div>

        <div className="flex w-full flex-col items-center gap-2 text-center">
          <h1 className="w-full font-[family-name:var(--font-display)] text-[36px] leading-[46px] text-[color:var(--color-pipeline-ink)]">
            {title}
          </h1>
          <p className="w-full font-[family-name:var(--font-body)] text-[length:var(--text-pipeline-body)] leading-[var(--text-pipeline-body--line-height)] text-[color:var(--color-pipeline-ink-muted)]">
            {body}
          </p>
        </div>
      </div>

      {error ? (
        <div
          role="alert"
          data-testid="sign-in-error"
          className="w-full rounded-[var(--radius-pipeline-card)] border border-solid border-[color:var(--color-pipeline-negative)] bg-[rgba(192,57,43,0.06)] p-3 text-center font-[family-name:var(--font-body)] text-[length:var(--text-pipeline-caption)] leading-[var(--text-pipeline-caption--line-height)] text-[color:var(--color-pipeline-ink)]"
        >
          {error}
        </div>
      ) : null}

      <div className="flex w-full flex-col items-start gap-3">{children}</div>
    </div>
  );
}

export function SignInCard() {
  const { status, error, signIn, verifyEmail } = useTrusteeSession();
  const busy = status === "connecting";
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const [step, setStep] = useState<
    "credentials" | "code" | "setup-email" | "setup-code"
  >("credentials");
  const [newPassword, setNewPassword] = useState("");
  const [setupBusy, setSetupBusy] = useState(false);
  const [setupError, setSetupError] = useState<string>();
  const setup = step === "setup-email" || step === "setup-code";
  // shortcut: no "resend code". Calling login again does not issue a new passcode, and resend-otp needs a captcha this app does not load. Upgrade when the trustee app mounts Turnstile.

  const runSetup = async () => {
    setSetupBusy(true);
    setSetupError(undefined);
    try {
      if (step === "setup-email") {
        await postTrusteeCode(email);
        setStep("setup-code");
      } else {
        await postTrusteePassword(email, code, newPassword);
        setCode("");
        setNewPassword("");
        setStep("credentials");
      }
    } catch (err) {
      setSetupError(
        err instanceof ApiError && err.status === 401
          ? "The code is wrong or has expired."
          : err instanceof ApiError && err.status === 400
            ? err.message
            : err instanceof ApiError && err.status === 429
              ? "Too many requests. Please try again later."
              : "Could not reach the sign-in service. Please try again.",
      );
    } finally {
      setSetupBusy(false);
    }
  };

  return (
    <SessionCard
      testId="sign-in-card"
      title={
        setup ? "First sign-in / set password" : "Sign in to access Pipeline"
      }
      body={
        step === "setup-email"
          ? "Enter your work email. If it has Pipeline access, we email you a code."
          : step === "setup-code"
            ? "Enter the code we emailed you and choose a password."
            : step === "code"
              ? "Enter the verification code we emailed you when you signed up."
              : "Sign in with your email to unlock the dashboard, metrics, and deal activity."
      }
      error={setup ? setupError : status === "unauthorized" ? error : undefined}
    >
      <form
        className="flex w-full flex-col items-start gap-3"
        data-testid="email-sign-in"
        onSubmit={(e) => {
          e.preventDefault();
          if (setup) {
            void runSetup();
            return;
          }
          if (step === "code") {
            void verifyEmail(email, code);
            return;
          }
          void signIn(email, password).then((next) => {
            if (next === "verify-email") setStep("code");
          });
        }}
      >
        {step === "setup-email" ? (
          <TextField
            type="email"
            placeholder="Email"
            aria-label="Email"
            autoComplete="username"
            value={email}
            onChange={setEmail}
            disabled={setupBusy}
          />
        ) : step === "setup-code" ? (
          <>
            <TextField
              placeholder="Verification code"
              autoComplete="one-time-code"
              inputMode="numeric"
              aria-label="Verification code"
              value={code}
              onChange={setCode}
              disabled={setupBusy}
            />
            <TextField
              type="password"
              placeholder="New password"
              aria-label="New password"
              autoComplete="new-password"
              value={newPassword}
              onChange={setNewPassword}
              disabled={setupBusy}
            />
          </>
        ) : step === "code" ? (
          <TextField
            placeholder="Verification code"
            autoComplete="one-time-code"
            inputMode="numeric"
            aria-label="Verification code"
            value={code}
            onChange={setCode}
            disabled={busy}
          />
        ) : (
          <>
            <TextField
              type="email"
              placeholder="Email"
              aria-label="Email"
              autoComplete="username"
              value={email}
              onChange={setEmail}
              disabled={busy}
            />
            <TextField
              type="password"
              placeholder="Password"
              aria-label="Password"
              autoComplete="current-password"
              value={password}
              onChange={setPassword}
              disabled={busy}
            />
          </>
        )}
        <Button
          type="submit"
          variant="primary-dark"
          className={BUTTON_CLASSNAME}
          disabled={
            setup
              ? setupBusy ||
                (step === "setup-email" ? !email : !code || !newPassword)
              : busy || (step === "code" ? !code : !email || !password)
          }
        >
          {setup
            ? step === "setup-email"
              ? "Send code"
              : "Set password"
            : busy
              ? "Signing in…"
              : step === "code"
                ? "Verify and sign in"
                : "Sign in"}
        </Button>
        {step === "code" || setup ? (
          <Button
            type="button"
            variant="secondary"
            className={BUTTON_CLASSNAME}
            disabled={busy || setupBusy}
            onClick={() => {
              setCode("");
              setNewPassword("");
              setSetupError(undefined);
              setStep("credentials");
            }}
          >
            Back to sign in
          </Button>
        ) : (
          <Button
            type="button"
            variant="secondary"
            className={BUTTON_CLASSNAME}
            disabled={busy}
            onClick={() => setStep("setup-email")}
          >
            First sign-in / forgot password
          </Button>
        )}
        <p className={CAPTION_CLASSNAME}>
          No account? Contact your administrator.
        </p>
      </form>
    </SessionCard>
  );
}

export function NoAccessCard() {
  const { address, rolesUnavailable, signOut } = useTrusteeSession();
  return (
    <SessionCard
      testId="no-access-card"
      title={rolesUnavailable ? "Checking your access" : "No access"}
      body={
        rolesUnavailable
          ? "Could not check your access right now. It will be retried shortly."
          : `${address ?? "This account"} has no Pipeline role. Ask your administrator to permit your email in Fordefi.`
      }
    >
      <Button
        variant="primary-dark"
        className={BUTTON_CLASSNAME}
        onClick={signOut}
      >
        Sign out
      </Button>
    </SessionCard>
  );
}

export default SignInCard;
