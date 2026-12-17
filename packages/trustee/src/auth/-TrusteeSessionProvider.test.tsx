// spec: docs/frontend/trustee-flows.md#session--auth
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor, act } from "@testing-library/react";
import {
  TrusteeSessionProvider,
  useTrusteeSession,
  type TrusteeSessionContextValue,
} from "./TrusteeSessionProvider";
import {
  _resetSessionStoreForTests,
  getSessionToken,
  setSession,
} from "./sessionStore";
import { ApiError, ApiUnauthorizedError } from "@/api/client";

const mockEvmDisconnect = vi.fn();
const mockStellarDisconnect = vi.fn();
let walletConnected = false;

vi.mock("@pipeline/wallet-connect", () => ({
  useEvmWallet: () => ({ isConnected: false, disconnect: mockEvmDisconnect }),
  useStellarWallet: () => ({
    isConnected: walletConnected,
    disconnect: mockStellarDisconnect,
  }),
}));

const mockLogin = vi.fn();
const mockVerifyOtp = vi.fn();
const mockRoles = vi.fn();
vi.mock("@/api/auth", () => ({
  postEmailLogin: (...a: unknown[]) => mockLogin(...a),
  postVerifyOtp: (...a: unknown[]) => mockVerifyOtp(...a),
  getAuthMe: async () => ({ roles: await mockRoles(), roleVaults: {} }),
}));

vi.mock("@/lib/env", () => ({
  ENV: { EVM_CHAIN_ID: 560048, STELLAR_CHAIN_ID: 99000001 },
}));

let session: TrusteeSessionContextValue;

function Probe() {
  session = useTrusteeSession();
  return (
    <div>
      <span data-testid="status">{session.status}</span>
      <span data-testid="error">{session.error ?? ""}</span>
      <span data-testid="roles">{session.roles?.join(",") ?? "?"}</span>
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

const TOKEN = { token: "jwt", expiresIn: 86400 };

beforeEach(() => {
  _resetSessionStoreForTests();
  vi.clearAllMocks();
  walletConnected = false;
  mockRoles.mockResolvedValue(["trustee"]);
});

describe("TrusteeSessionProvider", () => {
  it("signs in by email without any wallet and loads the roles", async () => {
    mockLogin.mockResolvedValue(TOKEN);
    renderProvider();

    await act(() => session.signIn(" Ops@Example.com ", "pw"));

    expect(mockLogin).toHaveBeenCalledWith(" Ops@Example.com ", "pw");
    expect(getSessionToken()).toBe("jwt");
    expect(session.address).toBe("ops@example.com");
    await waitFor(() =>
      expect(screen.getByTestId("roles")).toHaveTextContent("trustee"),
    );
  });

  it("asks for the emailed code when the email is not verified, then signs in", async () => {
    mockLogin.mockRejectedValue(new ApiError("email_not_verified", 403));
    mockVerifyOtp.mockResolvedValue(TOKEN);
    renderProvider();

    let next: unknown;
    await act(async () => {
      next = await session.signIn("a@b.c", "pw");
    });
    expect(next).toBe("verify-email");
    expect(screen.getByTestId("status")).toHaveTextContent("unauthenticated");

    await act(() => session.verifyEmail("a@b.c", "123456"));
    expect(mockVerifyOtp).toHaveBeenCalledWith("a@b.c", "123456");
    expect(screen.getByTestId("status")).toHaveTextContent("authenticated");
  });

  it.each([
    [
      new ApiUnauthorizedError("invalid credentials"),
      "Incorrect email or password.",
    ],
    [
      new ApiError("account_suspended", 403),
      "This account is suspended. Contact your administrator.",
    ],
    [
      new ApiError("too many", 429),
      "Too many sign-in attempts. Try again in a minute.",
    ],
    [
      new TypeError("fetch failed"),
      "Could not reach the sign-in service. Please try again.",
    ],
  ])("maps a failed login to a message (%s)", async (err, message) => {
    mockLogin.mockRejectedValue(err);
    renderProvider();
    await act(() => session.signIn("a@b.c", "pw"));
    expect(screen.getByTestId("status")).toHaveTextContent("unauthorized");
    expect(screen.getByTestId("error")).toHaveTextContent(message);
    expect(getSessionToken()).toBeUndefined();
  });

  it("reports empty roles for a signed-in user without access", async () => {
    mockRoles.mockResolvedValue([]);
    setSession({
      token: "t",
      address: "a@b.c",
      chainId: 1,
      expiresAt: Date.now() + 60_000,
    });
    renderProvider();
    await waitFor(() => expect(session.roles).toEqual([]));
    expect(session.status).toBe("authenticated");
  });

  it("drops the session when /v1/auth/me answers 401, keeps it on other failures", async () => {
    mockRoles.mockRejectedValue(new TypeError("offline"));
    setSession({
      token: "t",
      address: "a@b.c",
      chainId: 1,
      expiresAt: Date.now() + 60_000,
    });
    const { unmount } = renderProvider();
    await waitFor(() => expect(session.rolesUnavailable).toBe(true));
    expect(session.status).toBe("authenticated");
    unmount();

    mockRoles.mockRejectedValue(
      new ApiUnauthorizedError("invalid or expired token"),
    );
    renderProvider();
    await waitFor(() => expect(session.status).toBe("unauthenticated"));
    expect(getSessionToken()).toBeUndefined();
  });

  it("ends the session with the suspended message when /v1/auth/me answers 403 account_suspended", async () => {
    mockRoles.mockRejectedValue(new ApiError("account_suspended", 403));
    setSession({
      token: "t",
      address: "a@b.c",
      chainId: 1,
      expiresAt: Date.now() + 60_000,
    });
    renderProvider();
    await waitFor(() =>
      expect(screen.getByTestId("status")).toHaveTextContent("unauthorized"),
    );
    expect(screen.getByTestId("error")).toHaveTextContent(
      "This account is suspended.",
    );
    expect(getSessionToken()).toBeUndefined();
  });

  it("sign-out ends the session and disconnects a connected wallet", async () => {
    walletConnected = true;
    setSession({
      token: "t",
      address: "a@b.c",
      chainId: 1,
      expiresAt: Date.now() + 60_000,
    });
    renderProvider();
    act(() => session.signOut());
    expect(getSessionToken()).toBeUndefined();
    expect(mockStellarDisconnect).toHaveBeenCalledTimes(1);
    expect(mockEvmDisconnect).not.toHaveBeenCalled();
  });
});
