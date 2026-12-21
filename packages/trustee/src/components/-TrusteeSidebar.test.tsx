/**
 * Tests for TrusteeSidebar (#786) — the persistent left nav panel replacing
 * the #777 scaffold's topbar.
 *
 * Mocks `useTrusteeSession` (per the exec plan's test strategy) and mounts a
 * minimal in-test TanStack router (mirroring
 * `packages/frontend/src/components/TopBar.test.tsx`) so `Link`/`activeProps`
 * resolve real active-route state without needing the full app router tree.
 *
 * Also covers the network switcher (issue #1032): the static badge in the
 * account chip, the `⋯` popover's switch-network rows, and the mainnet
 * confirm dialog — `getNetworkSwitcherState` is stubbed (controllable per
 * test) while the real `navigateToNetworkLink` runs unmocked; the mainnet
 * gate is the styled `NetworkSwitchDialog` (#1032 polish).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import {
  act,
  render,
  screen,
  fireEvent,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import {
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
  createMemoryHistory,
} from "@tanstack/react-router";
import { TrusteeSidebar } from "./TrusteeSidebar";
import { TRUSTEE_NAV_ITEMS } from "@/lib/nav";
import { getActiveNetwork, setActiveNetwork } from "@/lib/activeNetwork";
import { ENV } from "@/lib/env";

const mockSignOut = vi.fn();
const mockOpenConnectModal = vi.fn();
const mockDisconnect = vi.fn();
const mockConnect = vi.fn();
let mockStellarWallet: { isConnected: boolean; address?: string } = {
  isConnected: false,
};
const mockEvmDisconnect = vi.fn();
let mockEvmWallet: { isConnected: boolean; address?: string } = {
  isConnected: false,
};

vi.mock("@pipeline/wallet-connect", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@pipeline/wallet-connect")>()),
  useStellarWallet: () => ({
    ...mockStellarWallet,
    disconnect: mockDisconnect,
    connect: mockConnect,
  }),
  useEvmWallet: () => ({ ...mockEvmWallet, disconnect: mockEvmDisconnect }),
  useConnectModal: () => ({ open: mockOpenConnectModal }),
}));

const ALL_ROLES = [
  "staff",
  "risk_council",
  "trustee",
  "cash_reporter",
  "security_agent",
  "inspection_operator",
];
let mockSessionState: {
  address: string | undefined;
  roles: string[];
  roleVaults: Record<string, string[]>;
} = {
  address: "ops@example.com",
  roles: ALL_ROLES,
  roleVaults: {},
};
const mockShowToast = vi.fn();
vi.mock("@/components/ToastProvider", () => ({
  useToast: () => ({ showToast: mockShowToast }),
}));

vi.mock("@/auth/TrusteeSessionProvider", () => ({
  useTrusteeSession: () => ({
    ...mockSessionState,
    signOut: mockSignOut,
  }),
}));

const { mockBadgeCounts } = vi.hoisted(() => ({
  mockBadgeCounts: { value: {} as Record<string, number> },
}));

vi.mock("@/components/useNavBadgeCounts", () => ({
  useNavBadgeCounts: () => mockBadgeCounts.value,
}));

const { mockNetworkSwitcherState } = vi.hoisted(() => ({
  mockNetworkSwitcherState: {
    currentNetwork: { id: "testnet", label: "Testnet" },
    otherNetworks: [] as { id: string; label: string; url: string }[],
  },
}));

// The real ENV is frozen; a mutable copy lets a test turn EVM off (#2935).
vi.mock("@/lib/env", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/lib/env")>();
  return { ...original, ENV: { ...original.ENV } };
});

vi.mock("@/lib/networkSwitcher", async (importOriginal) => {
  const original =
    await importOriginal<typeof import("@/lib/networkSwitcher")>();
  return {
    ...original,
    getNetworkSwitcherState: () => mockNetworkSwitcherState,
  };
});

// jsdom's `Location.prototype.assign` is non-configurable, so `vi.spyOn`
// cannot redefine it directly — replace `window.location` itself with a
// stand-in object for the duration of the test instead.
const ORIGINAL_WINDOW_LOCATION = window.location;

function mockLocationAssign() {
  const assign = vi.fn();
  Object.defineProperty(window, "location", {
    value: { ...ORIGINAL_WINDOW_LOCATION, assign },
    configurable: true,
    writable: true,
  });
  return assign;
}

function restoreWindowLocation() {
  Object.defineProperty(window, "location", {
    value: ORIGINAL_WINDOW_LOCATION,
    configurable: true,
    writable: true,
  });
}

/** Builds a minimal in-test router that renders <TrusteeSidebar/> on every route. */
function buildRouter(initialPath: string) {
  const rootRoute = createRootRoute({
    component: () => <TrusteeSidebar />,
  });
  const children = TRUSTEE_NAV_ITEMS.map((item) =>
    createRoute({
      getParentRoute: () => rootRoute,
      path: item.path,
      component: () => null,
    }),
  );
  const routeTree = rootRoute.addChildren(children);
  return createRouter({
    routeTree,
    history: createMemoryHistory({ initialEntries: [initialPath] }),
  });
}

function renderSidebar(initialPath = "/") {
  const router = buildRouter(initialPath);
  return render(<RouterProvider router={router} />);
}

beforeEach(() => {
  mockSignOut.mockClear();
  mockOpenConnectModal.mockClear();
  mockDisconnect.mockClear();
  mockStellarWallet = { isConnected: false };
  mockEvmDisconnect.mockClear();
  mockEvmWallet = { isConnected: false };
  localStorage.clear();
  mockBadgeCounts.value = {};
  mockSessionState = {
    address: "ops@example.com",
    roles: ALL_ROLES,
    roleVaults: {},
  };
  mockShowToast.mockClear();
  mockNetworkSwitcherState.currentNetwork = { id: "testnet", label: "Testnet" };
  mockNetworkSwitcherState.otherNetworks = [];
});

describe("TrusteeSidebar", () => {
  it("renders without throwing", () => {
    expect(() => renderSidebar()).not.toThrow();
  });

  it("renders the Pipeline wordmark in white (visible on the navy sidebar)", async () => {
    renderSidebar();
    const logo = await screen.findByRole("img", { name: "Pipeline" });
    expect(logo).toBeInTheDocument();
    // `Logo` defaults to an inline `style={{ color: brand navy }}`, which
    // would make the wordmark invisible on this navy sidebar unless
    // overridden — guard the override explicitly (regression: the wordmark
    // was invisible before this was caught in review).
    expect(logo.style.color).toBe("var(--color-pipeline-on-dark)");
  });

  it("renders every nav item as a link to its route", async () => {
    renderSidebar();
    await screen.findByRole("img", { name: "Pipeline" });
    for (const item of TRUSTEE_NAV_ITEMS) {
      const link = screen.getByRole("link", { name: item.navLabel });
      expect(link).toHaveAttribute("href", item.path);
    }
  });

  it("marks the current route's nav item active via aria-current, with brand-on-white text; inactive items stay white-on-transparent", async () => {
    renderSidebar("/loans");
    const active = await screen.findByRole("link", {
      name: "Loans",
      current: "page",
    });
    expect(active).toBeInTheDocument();
    // Active: white surface + brand-navy text/icon (never both the brand and
    // on-dark color classes at once — that was the white-on-white regression
    // caught in review, where TanStack Router concatenates rather than
    // replaces `className`/`activeProps.className`).
    expect(active.className).toContain(
      "bg-[color:var(--color-pipeline-surface)]",
    );
    expect(active.className).toContain(
      "text-[color:var(--color-pipeline-brand)]",
    );
    expect(active.className).not.toContain(
      "text-[color:var(--color-pipeline-on-dark)]",
    );

    // Other items are not marked active, and keep the white-on-transparent
    // (on-dark) label color, not brand.
    const overview = screen.getByRole("link", { name: "Overview" });
    expect(overview).not.toHaveAttribute("aria-current");
    expect(overview.className).toContain(
      "text-[color:var(--color-pipeline-on-dark)]",
    );
    expect(overview.className).not.toContain(
      "text-[color:var(--color-pipeline-brand)]",
    );
  });

  it("marks Overview active on the index route", async () => {
    renderSidebar("/");
    const active = await screen.findByRole("link", {
      name: "Overview",
      current: "page",
    });
    expect(active).toBeInTheDocument();
    expect(active.className).toContain(
      "text-[color:var(--color-pipeline-brand)]",
    );
  });

  it("renders the LP Counterparties link pointing at /lp-counterparties with a glyph", async () => {
    renderSidebar();
    await screen.findByRole("img", { name: "Pipeline" });
    const link = screen.getByRole("link", { name: "LP Counterparties" });
    expect(link).toHaveAttribute("href", "/lp-counterparties");
    expect(link.querySelector("svg")).not.toBeNull();
  });

  it("renders the served counts on Origination, Loans and Cash Management only", async () => {
    mockBadgeCounts.value = {
      "/origination": 2,
      "/loans": 3,
      "/cash-management": 5,
    };
    renderSidebar();
    await screen.findByRole("img", { name: "Pipeline" });
    const expected: Record<string, string> = {
      Origination: "2",
      Loans: "3",
      "Cash Management": "5",
    };
    for (const item of TRUSTEE_NAV_ITEMS) {
      const link = screen.getByRole("link", {
        name: new RegExp(`^${item.navLabel}`),
      });
      const badge = within(link).queryByTestId("trustee-nav-badge");
      const text = expected[item.navLabel];
      if (text === undefined) expect(badge).not.toBeInTheDocument();
      else expect(badge).toHaveTextContent(text);
    }
  });

  it("gives the active item's badge the brand variant and leaves inactive badges alone", async () => {
    mockBadgeCounts.value = { "/origination": 2, "/loans": 3 };
    renderSidebar("/loans");
    await screen.findByRole("img", { name: "Pipeline" });
    const active = within(
      screen.getByRole("link", { name: /^Loans/ }),
    ).getByTestId("trustee-nav-badge");
    const inactive = within(
      screen.getByRole("link", { name: /^Origination/ }),
    ).getByTestId("trustee-nav-badge");
    expect(active).toHaveAttribute("data-active", "true");
    expect(active.className).toContain(
      "bg-[color:var(--color-pipeline-brand)]",
    );
    expect(inactive).not.toHaveAttribute("data-active");
    expect(inactive.className).not.toContain(
      "bg-[color:var(--color-pipeline-brand)]",
    );
  });

  it("renders no badge when no counts are supplied", async () => {
    renderSidebar();
    await screen.findByRole("img", { name: "Pipeline" });
    expect(screen.queryByTestId("trustee-nav-badge")).not.toBeInTheDocument();
  });

  const GA = "GDRPUQ0000000000000000000000000000000000000000000000AAAA";
  const GB = "GC4O50000000000000000000000000000000000000000000000000BBBB";
  const VAULTS = { risk_council: [GA], trustee: [GB] };
  const openMenu = async () =>
    fireEvent.click(
      await screen.findByRole("button", { name: "Account menu" }),
    );

  it.each([
    [GA, "Risk Council"],
    [GB, "Trustee"],
    [undefined, "Wallet not connected"],
    ["GUNKNOWN", "No role for this wallet"],
  ])(
    "the chip shows one current role for wallet %s: %s",
    async (addr, text) => {
      mockSessionState = { ...mockSessionState, roleVaults: VAULTS };
      mockStellarWallet = { isConnected: Boolean(addr), address: addr };
      renderSidebar();
      expect(
        await screen.findByTestId("trustee-current-role"),
      ).toHaveTextContent(new RegExp("^" + text + "$"));
      const chip = screen.getByTestId("trustee-account-chip");
      expect(chip).not.toHaveTextContent(
        /Testnet|Mainnet|Wallet G|Connect wallet/,
      );
    },
  );

  it("the menu lists all roles with the current one marked, and the wallet above Refresh wallet", async () => {
    mockSessionState = { ...mockSessionState, roleVaults: VAULTS };
    mockStellarWallet = { isConnected: true, address: GB };
    renderSidebar();
    await openMenu();
    const group = screen.getByTestId("trustee-roles-group");
    expect(group).toHaveTextContent("Your roles");
    expect(group).toHaveTextContent("Risk Council");
    expect(group.querySelector("[aria-current]")).toHaveTextContent("Trustee");
    const wallet = screen.getByTestId("trustee-wallet");
    expect(wallet).toHaveAttribute("title", GB);
    expect(wallet).not.toHaveTextContent(GB);
    expect(screen.getAllByRole("menuitem").map((i) => i.textContent)).toEqual([
      wallet.textContent,
      "Refresh wallet",
      "Disconnect",
      "Sign out",
    ]);
  });

  it("clicking the wallet address copies it and toasts", async () => {
    mockStellarWallet = { isConnected: true, address: GB };
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText },
      configurable: true,
    });
    renderSidebar();
    await openMenu();
    fireEvent.click(screen.getByTestId("trustee-wallet"));
    await waitFor(() =>
      expect(mockShowToast).toHaveBeenCalledWith("Address copied"),
    );
    expect(writeText).toHaveBeenCalledWith(GB);
  });

  it("Refresh wallet disconnects and reopens the picker without signing out (#2755)", async () => {
    mockStellarWallet = { isConnected: true, address: GB };
    renderSidebar();
    await openMenu();
    fireEvent.click(screen.getByTestId("trustee-wallet-change"));
    expect(mockDisconnect).toHaveBeenCalledTimes(1);
    expect(mockOpenConnectModal).toHaveBeenCalledTimes(1);
    expect(mockSignOut).not.toHaveBeenCalled();
  });

  it("on Arbitrum One, Refresh wallet reopens the picker only after the disconnect landed (#2997)", async () => {
    mockEvmWallet = { isConnected: true, address: "0xAbCd" };
    setActiveNetwork("evm");
    const router = buildRouter("/");
    const { rerender } = render(<RouterProvider router={router} />);
    await openMenu();
    fireEvent.click(screen.getByTestId("trustee-wallet-change"));
    expect(mockEvmDisconnect).toHaveBeenCalledTimes(1);
    expect(mockOpenConnectModal).not.toHaveBeenCalled();
    mockEvmWallet = { isConnected: false };
    // a network change re-renders the sidebar's hooks with the new wallet state
    act(() => setActiveNetwork("stellar"));
    act(() => setActiveNetwork("evm"));
    rerender(<RouterProvider router={router} />);
    await waitFor(() => expect(mockOpenConnectModal).toHaveBeenCalledTimes(1));
  });

  it("without a wallet the menu offers Connect wallet and Sign out only (#2763)", async () => {
    renderSidebar();
    await openMenu();
    expect(screen.getAllByRole("menuitem").map((i) => i.textContent)).toEqual([
      "Connect wallet",
      "Sign out",
    ]);
    fireEvent.click(screen.getByTestId("trustee-wallet-connect"));
    expect(mockOpenConnectModal).toHaveBeenCalledTimes(1);
    expect(mockDisconnect).not.toHaveBeenCalled();
  });

  it("shows only the sections the session's roles allow (#2797)", async () => {
    mockSessionState = {
      ...mockSessionState,
      roles: ["staff", "cash_reporter", "inspection_operator"],
    };
    renderSidebar();
    await screen.findByRole("img", { name: "Pipeline" });
    const nav = screen.getByRole("navigation", { name: "Trustee sections" });
    expect(
      Array.from(nav.querySelectorAll("a")).map((a) => a.textContent),
    ).toEqual([
      "Overview",
      "Origination",
      "Loans",
      "Cash Management",
      "LP Counterparties",
      "Audit Log",
      "Transactions",
    ]);
  });

  it("on Arbitrum One, Disconnect disconnects the EVM wallet, not the Stellar one (#2837)", async () => {
    mockStellarWallet = { isConnected: true, address: GB };
    mockEvmWallet = {
      isConnected: true,
      address: "0xAbCdEf0000000000000000000000000000000001",
    };
    setActiveNetwork("evm");
    renderSidebar();
    await openMenu();
    expect(screen.getByTestId("trustee-wallet")).toHaveAttribute(
      "title",
      "0xAbCdEf0000000000000000000000000000000001",
    );
    fireEvent.click(screen.getByTestId("trustee-wallet-disconnect"));
    expect(mockEvmDisconnect).toHaveBeenCalledTimes(1);
    expect(mockDisconnect).not.toHaveBeenCalled();
  });

  it("the network switch sits above the account email and changes the active network (#2935)", async () => {
    renderSidebar();
    const sw = await screen.findByTestId("trustee-network-switch");
    const email = screen.getByTestId("trustee-account-address");
    expect(
      sw.compareDocumentPosition(email) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    fireEvent.click(screen.getByTestId("trustee-network-switch-evm"));
    expect(screen.getByTestId("trustee-network-switch-evm")).toHaveAttribute(
      "aria-checked",
      "true",
    );
    expect(getActiveNetwork()).toBe("evm");
  });

  it("with EVM off the chip has no network switch, only the avatar / email / role row (#2935)", async () => {
    const evmDisabled = ENV.EVM_DISABLED;
    Object.assign(ENV, { EVM_DISABLED: true });
    try {
      renderSidebar();
      const chip = await screen.findByTestId("trustee-account-chip");
      expect(
        screen.queryByTestId("trustee-network-switch"),
      ).not.toBeInTheDocument();
      expect(within(chip).queryByRole("radiogroup")).not.toBeInTheDocument();
      expect(within(chip).getByTestId("trustee-account-address")).toHaveTextContent(
        "ops@example.com",
      );
      expect(within(chip).getByTestId("trustee-current-role")).toBeInTheDocument();
      expect(
        within(chip).getByRole("button", { name: "Account menu" }),
      ).toBeInTheDocument();
    } finally {
      Object.assign(ENV, { EVM_DISABLED: evmDisabled });
    }
  });

  it("renders the avatar glyph in white on the dark sidebar (#1102)", async () => {
    renderSidebar();
    const chip = await screen.findByTestId("trustee-account-chip");
    const avatarWrap = chip.querySelector("div[aria-hidden='true']");
    expect(avatarWrap).not.toBeNull();
    expect(avatarWrap!.className).toContain("text-white");
    expect(avatarWrap!.className).toContain("border-white");
  });

  it("renders nothing for the account chip when address is undefined", async () => {
    mockSessionState = { ...mockSessionState, address: undefined };
    renderSidebar();
    await screen.findByRole("img", { name: "Pipeline" });
    expect(
      screen.queryByTestId("trustee-account-chip"),
    ).not.toBeInTheDocument();
    expect(screen.queryByText(/undefined/)).not.toBeInTheDocument();
  });

  it("'⋯' opens a menu with Sign out, and clicking it calls signOut", async () => {
    renderSidebar();

    const menuButton = await screen.findByRole("button", {
      name: "Account menu",
    });
    expect(
      screen.queryByRole("menuitem", { name: "Sign out" }),
    ).not.toBeInTheDocument();

    fireEvent.click(menuButton);

    const signOutItem = await screen.findByRole("menuitem", {
      name: "Sign out",
    });
    expect(signOutItem).toBeInTheDocument();

    fireEvent.click(signOutItem);
    await waitFor(() => expect(mockSignOut).toHaveBeenCalledTimes(1));
  });
});

describe("TrusteeSidebar — network switcher (issue #1032)", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    restoreWindowLocation();
  });

  it("has no network label in the chip and no switcher group when unconfigured", async () => {
    renderSidebar();
    expect(
      await screen.findByTestId("trustee-account-chip"),
    ).not.toHaveTextContent("Testnet");
    expect(
      screen.queryByTestId("trustee-network-badge"),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByTestId("trustee-network-switcher-group"),
    ).not.toBeInTheDocument();
  });

  it("renders an other-network row in the ⋯ popover when configured", async () => {
    mockNetworkSwitcherState.otherNetworks = [
      {
        id: "mainnet",
        label: "Mainnet",
        url: "https://dashboard.pipeline.one",
      },
    ];
    const user = userEvent.setup();
    renderSidebar();

    const menuButton = await screen.findByRole("button", {
      name: "Account menu",
    });
    await user.click(menuButton);

    expect(
      await screen.findByTestId("trustee-network-link-mainnet"),
    ).toBeInTheDocument();
  });

  it("clicking a non-mainnet other-network row navigates directly, without a dialog", async () => {
    mockNetworkSwitcherState.otherNetworks = [
      {
        id: "futurenet",
        label: "Futurenet",
        url: "https://futurenet.example.com",
      },
    ];
    const assignSpy = mockLocationAssign();

    const user = userEvent.setup();
    renderSidebar();

    await user.click(
      await screen.findByRole("button", { name: "Account menu" }),
    );
    await user.click(
      await screen.findByTestId("trustee-network-link-futurenet"),
    );

    expect(
      screen.queryByTestId("network-switch-dialog"),
    ).not.toBeInTheDocument();
    expect(assignSpy).toHaveBeenCalledWith("https://futurenet.example.com");
  });

  it("clicking a mainnet other-network row opens the confirm dialog; confirming navigates", async () => {
    mockNetworkSwitcherState.otherNetworks = [
      {
        id: "mainnet",
        label: "Mainnet",
        url: "https://dashboard.pipeline.one",
      },
    ];
    const assignSpy = mockLocationAssign();

    const user = userEvent.setup();
    renderSidebar();

    await user.click(
      await screen.findByRole("button", { name: "Account menu" }),
    );
    await user.click(await screen.findByTestId("trustee-network-link-mainnet"));

    expect(assignSpy).not.toHaveBeenCalled();
    expect(
      await screen.findByTestId("network-switch-dialog"),
    ).toBeInTheDocument();

    await user.click(screen.getByTestId("network-switch-confirm"));
    expect(assignSpy).toHaveBeenCalledWith("https://dashboard.pipeline.one");
  });

  it("cancelling the mainnet dialog does not navigate and closes it", async () => {
    mockNetworkSwitcherState.otherNetworks = [
      {
        id: "mainnet",
        label: "Mainnet",
        url: "https://dashboard.pipeline.one",
      },
    ];
    const assignSpy = mockLocationAssign();

    const user = userEvent.setup();
    renderSidebar();

    await user.click(
      await screen.findByRole("button", { name: "Account menu" }),
    );
    await user.click(await screen.findByTestId("trustee-network-link-mainnet"));
    await user.click(screen.getByTestId("network-switch-cancel"));

    expect(
      screen.queryByTestId("network-switch-dialog"),
    ).not.toBeInTheDocument();
    expect(assignSpy).not.toHaveBeenCalled();
  });
});
