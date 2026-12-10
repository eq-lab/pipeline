// spec: docs/frontend/trustee-flows.md#session--auth
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor, act } from "@testing-library/react";
import {
  TrusteeSessionProvider,
  useTrusteeSession,
} from "./TrusteeSessionProvider";
import { _resetSessionStoreForTests, getSessionToken } from "./sessionStore";

const mockPostEmailLogin = vi.fn();
const mockGetAuthRoles = vi.fn();
vi.mock("@/api/auth", () => ({
  postEmailLogin: (...args: unknown[]) => mockPostEmailLogin(...args),
  getAuthRoles: (...args: unknown[]) => mockGetAuthRoles(...args),
}));

vi.mock("@/lib/env", () => ({ ENV: { STELLAR_CHAIN_ID: 99000001 } }));

class ApiUnauthorizedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ApiUnauthorizedError";
  }
}

function Probe() {
  const session = useTrusteeSession();
  return (
    <div>
      <span data-testid="status">{session.status}</span>
      <span data-testid="address">{session.address ?? ""}</span>
      <span data-testid="error">{session.error ?? ""}</span>
      <button onClick={() => void session.signInWithEmail(" Me@X.io ", "pw")}>
        sign in
      </button>
      <button onClick={session.signOut}>sign out</button>
    </div>
  );
}

function renderProvider() {
  return render(
    <TrusteeSessionProvider>
      <Probe />
    </TrusteeSessionProvider>,
  );
}

beforeEach(() => {
  _resetSessionStoreForTests();
  mockPostEmailLogin.mockReset();
  mockGetAuthRoles.mockReset();
});

describe("TrusteeSessionProvider — email sign-in", () => {
  it("starts unauthenticated", () => {
    renderProvider();
    expect(screen.getByTestId("status")).toHaveTextContent("unauthenticated");
  });

  it("authenticates a user with a role and stores the lower-cased email", async () => {
    mockPostEmailLogin.mockResolvedValue({ token: "jwt", expiresIn: 86400 });
    mockGetAuthRoles.mockResolvedValue(["trustee"]);

    renderProvider();
    act(() => screen.getByText("sign in").click());

    await waitFor(() =>
      expect(screen.getByTestId("status")).toHaveTextContent("authenticated"),
    );
    expect(screen.getByTestId("address")).toHaveTextContent("me@x.io");
    expect(getSessionToken()).toBe("jwt");
  });

  it("rejects an account with no role", async () => {
    mockPostEmailLogin.mockResolvedValue({ token: "jwt", expiresIn: 86400 });
    mockGetAuthRoles.mockResolvedValue([]);

    renderProvider();
    act(() => screen.getByText("sign in").click());

    await waitFor(() =>
      expect(screen.getByTestId("status")).toHaveTextContent("unauthorized"),
    );
    expect(screen.getByTestId("error")).toHaveTextContent("no Pipeline role");
    expect(getSessionToken()).toBeUndefined();
  });

  it("maps a wrong password to an explanatory error", async () => {
    mockPostEmailLogin.mockRejectedValue(new ApiUnauthorizedError("bad"));

    renderProvider();
    act(() => screen.getByText("sign in").click());

    await waitFor(() =>
      expect(screen.getByTestId("error")).toHaveTextContent(
        "Incorrect email or password.",
      ),
    );
  });

  it("signOut clears the token", async () => {
    mockPostEmailLogin.mockResolvedValue({ token: "jwt", expiresIn: 86400 });
    mockGetAuthRoles.mockResolvedValue(["trustee"]);

    renderProvider();
    act(() => screen.getByText("sign in").click());
    await waitFor(() => expect(getSessionToken()).toBe("jwt"));

    act(() => screen.getByText("sign out").click());
    expect(getSessionToken()).toBeUndefined();
  });
});
