// spec: docs/frontend/trustee-flows.md#render-level-auth-gate-1008-1749
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import { SignInOverlay } from "./SignInOverlay";

const mockSignInWithEmail = vi.fn();

let mockSessionState: {
  status: "unauthenticated" | "connecting" | "authenticated" | "unauthorized";
  address: string | undefined;
  error: string | undefined;
} = { status: "unauthenticated", address: undefined, error: undefined };

vi.mock("@/auth/TrusteeSessionProvider", () => ({
  useTrusteeSession: () => ({
    ...mockSessionState,
    signInWithEmail: mockSignInWithEmail,
  }),
}));

beforeEach(() => {
  mockSignInWithEmail.mockClear();
  mockSessionState = {
    status: "unauthenticated",
    address: undefined,
    error: undefined,
  };
});

describe("Trustee sign-in overlay", () => {
  it("offers email sign-in only, with no wallet button", () => {
    render(<SignInOverlay />);

    expect(screen.getByTestId("sign-in-overlay")).toBeInTheDocument();
    expect(screen.getByTestId("email-sign-in")).toBeInTheDocument();
    expect(screen.queryByText(/wallet/i)).not.toBeInTheDocument();
  });

  it("submits the entered credentials", () => {
    render(<SignInOverlay />);

    fireEvent.change(screen.getByPlaceholderText("Email"), {
      target: { value: "a@b.io" },
    });
    fireEvent.change(screen.getByPlaceholderText("Password"), {
      target: { value: "pw" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Sign in with email" }));

    expect(mockSignInWithEmail).toHaveBeenCalledWith("a@b.io", "pw");
  });

  it("renders the error on status 'unauthorized'", () => {
    mockSessionState = {
      status: "unauthorized",
      address: undefined,
      error: "Incorrect email or password.",
    };
    render(<SignInOverlay />);

    expect(screen.getByTestId("sign-in-error")).toHaveTextContent(
      "Incorrect email or password.",
    );
  });
});
