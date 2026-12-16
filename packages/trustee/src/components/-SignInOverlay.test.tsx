// spec: docs/frontend/trustee-flows.md#session--auth
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { SignInOverlay } from "./SignInOverlay";

const mockSignIn = vi.fn();
const mockVerifyEmail = vi.fn();
let mockStatus = "unauthenticated";
let mockError: string | undefined;

vi.mock("@/auth/TrusteeSessionProvider", () => ({
  useTrusteeSession: () => ({
    status: mockStatus,
    error: mockError,
    signIn: mockSignIn,
    verifyEmail: mockVerifyEmail,
  }),
}));

function fill(label: string, value: string) {
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
}

beforeEach(() => {
  vi.clearAllMocks();
  mockStatus = "unauthenticated";
  mockError = undefined;
});

describe("Trustee sign-in card", () => {
  it("submits email and password, with no wallet prompt", () => {
    mockSignIn.mockResolvedValue(undefined);
    render(<SignInOverlay />);
    fill("Email", "ops@example.com");
    fill("Password", "pw");
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
    expect(mockSignIn).toHaveBeenCalledWith("ops@example.com", "pw");
  });

  it("switches to the emailed code for an unverified email", async () => {
    mockSignIn.mockResolvedValue("verify-email");
    render(<SignInOverlay />);
    fill("Email", "ops@example.com");
    fill("Password", "pw");
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));

    await screen.findByLabelText("Verification code");
    fill("Verification code", "123456");
    fireEvent.click(screen.getByRole("button", { name: "Verify and sign in" }));
    await waitFor(() =>
      expect(mockVerifyEmail).toHaveBeenCalledWith("ops@example.com", "123456"),
    );
  });

  it("shows the sign-in error on 'unauthorized'", () => {
    mockStatus = "unauthorized";
    mockError = "Incorrect email or password.";
    render(<SignInOverlay />);
    expect(screen.getByTestId("sign-in-error")).toHaveTextContent(
      "Incorrect email or password.",
    );
  });
});
