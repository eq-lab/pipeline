import { useState, type ReactNode } from "react";
import { Button, TextField } from "@pipeline/ui";
import { LockIcon } from "@/components/LockIcon";
import { useTrusteeSession } from "@/auth/TrusteeSessionProvider";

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
  const [step, setStep] = useState<"credentials" | "code">("credentials");

  return (
    <SessionCard
      testId="sign-in-card"
      title="Sign in to access Pipeline"
      body={
        step === "code"
          ? "Enter the verification code we emailed you when you signed up."
          : "Sign in with your email to unlock the dashboard, metrics, and deal activity."
      }
      error={status === "unauthorized" ? error : undefined}
    >
      <form
        className="flex w-full flex-col items-start gap-3"
        data-testid="email-sign-in"
        onSubmit={(e) => {
          e.preventDefault();
          if (step === "code") {
            void verifyEmail(email, code);
            return;
          }
          void signIn(email, password).then((next) => {
            if (next === "verify-email") setStep("code");
          });
        }}
      >
        {step === "code" ? (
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
          disabled={busy || (step === "code" ? !code : !email || !password)}
        >
          {busy
            ? "Signing in…"
            : step === "code"
              ? "Verify and sign in"
              : "Sign in"}
        </Button>
        {step === "code" ? (
          <>
            <Button
              type="button"
              variant="secondary"
              className={BUTTON_CLASSNAME}
              disabled={busy}
              onClick={() => {
                setCode("");
                void signIn(email, password);
              }}
            >
              Resend code
            </Button>
            <Button
              type="button"
              variant="secondary"
              className={BUTTON_CLASSNAME}
              disabled={busy}
              onClick={() => {
                setCode("");
                setStep("credentials");
              }}
            >
              Back to sign in
            </Button>
          </>
        ) : null}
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
