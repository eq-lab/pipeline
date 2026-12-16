import type { ReactNode } from "react";
import { SignInCard } from "@/components/SignInCard";

/**
 * Sign-in gate overlay (Figma `4174-31660`); the tint `rgba(246,248,248,0.8)`
 * has no design token. spec: docs/frontend/trustee-flows.md#session--auth.
 */
export function SignInOverlay({
  children = <SignInCard />,
}: {
  children?: ReactNode;
}) {
  return (
    <main
      className={[
        "flex min-h-screen w-full items-center justify-center p-4",
        "bg-[rgba(246,248,248,0.8)] backdrop-blur-[6px]",
      ].join(" ")}
      data-testid="sign-in-overlay"
    >
      {children}
    </main>
  );
}
