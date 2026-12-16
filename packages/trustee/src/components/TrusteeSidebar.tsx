/**
 * TrusteeSidebar — the persistent left nav panel, replacing the earlier
 * topbar nav.
 *
 * spec: docs/frontend/trustee-flows.md#trustee-sidebar-figma-node-41168855-aside
 * (incl. the #1032 network switcher, detailed in
 * docs/frontend/wallet-flows.md#network-switcher-cross-deployment-links).
 */
import { Fragment, useEffect, useRef, useState } from "react";
import { Link, useNavigate } from "@tanstack/react-router";
import { Logo, NetworkSwitchDialog } from "@pipeline/ui";
import {
  useConnectModal,
  useEvmWallet,
  useStellarWallet,
} from "@pipeline/wallet-connect";
import { ENV } from "@/lib/env";
import { setActiveNetwork, useActiveNetwork } from "@/lib/activeNetwork";
import { targetChainLabel } from "@/lib/targetChains";
import { ROLE_LABELS, navItemsFor, type TrusteeNavItem } from "@/lib/nav";
import { truncateAddress } from "@/lib/truncateAddress";
import {
  getNetworkSwitcherState,
  navigateToNetworkLink,
  shouldConfirmNetworkSwitch,
  type NetworkLink,
} from "@/lib/networkSwitcher";
import { useNavBadgeCounts } from "@/components/useNavBadgeCounts";
import { useRefreshWallet } from "@/components/useRefreshWallet";
import { useTrusteeSession } from "@/auth/TrusteeSessionProvider";
import {
  OverviewIcon,
  OriginationIcon,
  LoansIcon,
  CashManagementIcon,
  LpCounterpartiesIcon,
  RiskCouncilIcon,
  AuditLogIcon,
  AvatarIcon,
} from "@/components/TrusteeNavIcons";
import type { ComponentType, SVGProps } from "react";

// Documented scoped one-offs (no theme token exists) — same precedent as
// `SignInCard.tsx`.
const DIVIDER_COLOR = "rgba(235,233,230,0.25)";
const SUBTITLE_COLOR = "rgba(235,233,230,0.7)";
const BADGE_BG_COLOR = "rgba(191,189,187,0.24)";

const NAV_ICONS: Record<string, ComponentType<SVGProps<SVGSVGElement>>> = {
  "/": OverviewIcon,
  "/origination": OriginationIcon,
  "/loans": LoansIcon,
  "/cash-management": CashManagementIcon,
  "/lp-counterparties": LpCounterpartiesIcon,
  "/risk-council": RiskCouncilIcon,
  "/audit-log": AuditLogIcon,
};

// Divider placement, per the Figma frame: after Overview, and before the
// Risk Council / Audit Log group. LP Counterparties (#1270, no Figma) is the
// last item of the middle group, so the second divider moved to follow it.
const DIVIDER_AFTER_PATHS = new Set(["/", "/lp-counterparties"]);

function NavBadge({
  count,
  active,
}: {
  count: number | undefined;
  active: boolean;
}) {
  if (count === undefined) return null;
  return (
    <span
      className={`ml-auto flex h-5 min-w-5 shrink-0 items-center justify-center rounded-[4px] px-[7.5px] text-center font-[family-name:var(--font-body)] text-[length:var(--text-pipeline-caption)] ${active ? "bg-[color:var(--color-pipeline-brand)] text-[color:var(--color-pipeline-on-dark)]" : "text-[color:var(--color-pipeline-on-dark)]"}`}
      style={active ? undefined : { backgroundColor: BADGE_BG_COLOR }}
      data-testid="trustee-nav-badge"
      data-active={active ? "true" : undefined}
    >
      {count}
    </span>
  );
}

// spec: docs/frontend/trustee-flows.md#trustee-sidebar-figma-node-41168855-aside.
const NAV_ITEM_BASE_CLASSNAME =
  "flex h-14 w-full shrink-0 items-center gap-[14px] rounded-[4px] px-4";

function NavItem({
  item,
  badgeCount,
}: {
  item: TrusteeNavItem;
  badgeCount: number | undefined;
}) {
  const Icon = NAV_ICONS[item.path];
  return (
    <Link
      to={item.path}
      className={NAV_ITEM_BASE_CLASSNAME}
      activeOptions={{ exact: item.path === "/" }}
      activeProps={{
        className:
          "bg-[color:var(--color-pipeline-surface)] text-[color:var(--color-pipeline-brand)]",
        "aria-current": "page",
      }}
      inactiveProps={{
        className: "text-[color:var(--color-pipeline-on-dark)]",
      }}
    >
      {({ isActive }) => (
        <>
          <span
            className="flex size-5 shrink-0 items-center justify-center"
            aria-hidden="true"
          >
            {Icon ? <Icon /> : null}
          </span>
          <span className="font-[family-name:var(--font-body)] text-[length:var(--text-pipeline-body)] whitespace-nowrap">
            {item.navLabel}
          </span>
          <NavBadge count={badgeCount} active={isActive} />
        </>
      )}
    </Link>
  );
}

function Divider() {
  return (
    <div className="w-full shrink-0 py-3" aria-hidden="true">
      <div
        className="border-t border-solid"
        style={{ borderColor: DIVIDER_COLOR }}
      />
    </div>
  );
}

// Testnet dot is a muted on-dark tone; mainnet's is the amber "warning"
// token so it reads as a real-funds signal against the dark surfaces here
// (a navy dot on the navy sidebar/chip would be effectively invisible).
function networkDotClasses(id: string): string {
  return [
    "size-1.5 shrink-0 rounded-full",
    id === "mainnet"
      ? "bg-[color:var(--color-pipeline-warning)]"
      : "bg-white/40",
  ].join(" ");
}

/**
 * The account chip's "⋯" popover menu: switch-network rows (only when
 * `otherNetworks` is non-empty) above "Sign out".
 */
function AccountMenu({
  otherNetworks,
  hasWallet,
  open,
  setOpen,
  onChangeWallet,
  onDisconnect,
  onSignOut,
}: {
  otherNetworks: NetworkLink[];
  hasWallet: boolean;
  open: boolean;
  setOpen: (open: boolean) => void;
  onChangeWallet: () => void;
  onDisconnect: () => void;
  onSignOut: () => void;
}) {
  // Mainnet-bound switches confirm via the styled dialog (#1032).
  const [pendingLink, setPendingLink] = useState<NetworkLink | null>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const wasOpen = useRef(false);
  // Focus returns to the trigger when the menu closes (#2763).
  useEffect(() => {
    if (wasOpen.current && !open) triggerRef.current?.focus();
    wasOpen.current = open;
  }, [open]);
  const item =
    "flex w-full cursor-pointer items-center gap-2 bg-transparent px-3 py-2 text-left font-[family-name:var(--font-body)] text-[length:var(--text-pipeline-body)] text-[color:var(--color-pipeline-ink)] hover:bg-[color:var(--color-pipeline-surface-muted)]";
  const separator = (
    <div
      className="my-1 h-px border-t border-solid border-[color:var(--color-pipeline-line)]"
      role="separator"
      aria-hidden="true"
    />
  );

  return (
    <div className="relative shrink-0">
      <button
        ref={triggerRef}
        type="button"
        onClick={() => setOpen(!open)}
        aria-label="Account menu"
        aria-haspopup="menu"
        aria-expanded={open}
        className="flex cursor-pointer items-center justify-center bg-transparent p-0 text-[18px] leading-none opacity-70"
        style={{ color: SUBTITLE_COLOR }}
      >
        ⋯
      </button>
      {open ? (
        <div
          role="menu"
          aria-label="Account"
          className="absolute right-0 bottom-full mb-2 min-w-[180px] rounded-[4px] border border-solid border-[color:var(--color-pipeline-line)] bg-[color:var(--color-pipeline-surface)] py-1 shadow-lg"
        >
          {otherNetworks.length > 0 && (
            <>
              <div
                role="group"
                aria-label="Switch network"
                className="flex flex-col"
                data-testid="trustee-network-switcher-group"
              >
                {otherNetworks.map((link) => (
                  <button
                    key={link.id}
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setOpen(false);
                      if (shouldConfirmNetworkSwitch(link)) {
                        setPendingLink(link);
                      } else {
                        navigateToNetworkLink(link);
                      }
                    }}
                    data-testid={`trustee-network-link-${link.id}`}
                    className={item}
                  >
                    <span
                      className={networkDotClasses(link.id)}
                      aria-hidden="true"
                    />
                    Switch to {link.label}
                  </button>
                ))}
              </div>
              {separator}
            </>
          )}
          <div
            role="group"
            aria-label="Wallet"
            className="flex flex-col"
            data-testid="trustee-wallet-group"
          >
            {hasWallet ? (
              <>
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setOpen(false);
                    onChangeWallet();
                  }}
                  className={item}
                  data-testid="trustee-wallet-change"
                >
                  Refresh wallet
                </button>
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setOpen(false);
                    onDisconnect();
                  }}
                  className={item}
                  data-testid="trustee-wallet-disconnect"
                >
                  Disconnect
                </button>
              </>
            ) : (
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  setOpen(false);
                  onChangeWallet();
                }}
                className={item}
                data-testid="trustee-wallet-connect"
              >
                Connect wallet
              </button>
            )}
          </div>
          {separator}
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              setOpen(false);
              onSignOut();
            }}
            className={item}
          >
            Sign out
          </button>
        </div>
      ) : null}
      <NetworkSwitchDialog
        open={pendingLink !== null}
        targetLabel={pendingLink?.label ?? ""}
        isMainnet={pendingLink?.id === "mainnet"}
        onCancel={() => setPendingLink(null)}
        onConfirm={() => {
          if (pendingLink) navigateToNetworkLink(pendingLink);
        }}
      />
    </div>
  );
}

/** Display-only wallet entry: clicking it opens the account menu (#2763). */
function WalletStatus({
  wallet,
  menuOpen,
  onToggleMenu,
  onConnect,
}: {
  wallet: string | false | undefined;
  menuOpen: boolean;
  onToggleMenu: () => void;
  onConnect: () => void;
}) {
  const caption =
    "font-[family-name:var(--font-body)] text-[length:var(--text-pipeline-caption)] whitespace-nowrap";

  return wallet ? (
    <button
      type="button"
      onClick={onToggleMenu}
      aria-haspopup="menu"
      aria-expanded={menuOpen}
      className={`${caption} flex cursor-pointer flex-col items-start bg-transparent p-0 text-left`}
      style={{ color: SUBTITLE_COLOR }}
      title={wallet}
      data-testid="trustee-wallet"
    >
      <span>Wallet {truncateAddress(wallet)}</span>
    </button>
  ) : (
    <button
      type="button"
      onClick={onConnect}
      className={`${caption} cursor-pointer bg-transparent p-0 underline`}
      style={{ color: SUBTITLE_COLOR }}
      data-testid="trustee-connect-wallet"
    >
      Connect wallet
    </button>
  );
}

function AccountChip() {
  const { address, roles, signOut } = useTrusteeSession();
  const navigate = useNavigate();
  const { currentNetwork, otherNetworks } = getNetworkSwitcherState();
  const stellar = useStellarWallet();
  const evm = useEvmWallet();
  const { open: openConnectModal } = useConnectModal();
  const refreshWallet = useRefreshWallet();
  const [menuOpen, setMenuOpen] = useState(false);
  const chipRef = useRef<HTMLDivElement>(null);
  // Escape and an outside click close the one menu (the wallet entry counts as inside).
  useEffect(() => {
    if (!menuOpen) return;
    const onPointerDown = (e: MouseEvent) => {
      if (!chipRef.current?.contains(e.target as Node)) setMenuOpen(false);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setMenuOpen(false);
    };
    document.addEventListener("mousedown", onPointerDown, true);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", onPointerDown, true);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [menuOpen]);
  const network = useActiveNetwork();
  const active = network === "evm" ? evm : stellar;
  const wallet = active.isConnected && active.address;

  if (!address) return null;

  return (
    <div
      ref={chipRef}
      className="flex w-full shrink-0 items-center gap-3 border-t border-solid px-2 pt-[11px] pb-[10px]"
      style={{ borderColor: DIVIDER_COLOR }}
      data-testid="trustee-account-chip"
    >
      <div
        className="flex size-7 shrink-0 items-center justify-center rounded-full border border-solid border-white text-white"
        aria-hidden="true"
      >
        <AvatarIcon width={15} height={15} />
      </div>

      <div className="flex min-w-0 flex-1 flex-col">
        <span
          className="truncate font-[family-name:var(--font-body)] text-[length:var(--text-pipeline-body)] text-[color:var(--color-pipeline-on-dark)]"
          title={address}
          data-testid="trustee-account-address"
        >
          {address}
        </span>
        <span
          className="flex flex-col font-[family-name:var(--font-body)] text-[length:var(--text-pipeline-caption)]"
          style={{ color: SUBTITLE_COLOR }}
          data-testid="trustee-session-roles"
        >
          {roles
            ?.flatMap((r) => (ROLE_LABELS[r] ? [ROLE_LABELS[r]] : []))
            .map((label) => (
              <span key={label}>{label}</span>
            ))}
        </span>
        <span className="flex flex-col items-start gap-1">
          <WalletStatus
            wallet={wallet}
            menuOpen={menuOpen}
            onToggleMenu={() => setMenuOpen((v) => !v)}
            onConnect={openConnectModal}
          />
          <span
            className={[
              "inline-flex w-fit items-center gap-1.5 rounded-full px-2 py-0.5",
              "font-[family-name:var(--font-body)] text-[length:var(--text-pipeline-caption)] font-[var(--font-weight-medium)] whitespace-nowrap",
              currentNetwork.id === "mainnet"
                ? "bg-[color:var(--color-pipeline-warning)]/20 text-[color:var(--color-pipeline-warning)]"
                : "bg-white/12 text-white/85",
            ].join(" ")}
            data-testid="trustee-network-badge"
          >
            <span
              className={networkDotClasses(currentNetwork.id)}
              aria-hidden="true"
            />
            {currentNetwork.label}
          </span>
          {!ENV.EVM_DISABLED && (
            <span
              role="radiogroup"
              aria-label="Network"
              className="inline-flex w-fit overflow-hidden rounded-full border border-solid border-white/30 font-[family-name:var(--font-body)] text-[length:var(--text-pipeline-caption)]"
              data-testid="trustee-network-switch"
            >
              {(
                [
                  ["stellar", "Stellar"],
                  ["evm", targetChainLabel(ENV.EVM_CHAIN_ID)],
                ] as const
              ).map(([id, label]) => (
                <button
                  key={id}
                  type="button"
                  role="radio"
                  aria-checked={network === id}
                  onClick={() => setActiveNetwork(id)}
                  className={[
                    "px-2 py-0.5 whitespace-nowrap",
                    network === id
                      ? "bg-white text-[color:var(--color-pipeline-brand)]"
                      : "text-white/85",
                  ].join(" ")}
                  data-testid={`trustee-network-switch-${id}`}
                >
                  {label}
                </button>
              ))}
            </span>
          )}
        </span>
      </div>

      <AccountMenu
        otherNetworks={otherNetworks}
        hasWallet={Boolean(wallet)}
        open={menuOpen}
        setOpen={setMenuOpen}
        onChangeWallet={refreshWallet}
        onDisconnect={stellar.disconnect}
        onSignOut={() => {
          void navigate({ to: "/", replace: true });
          signOut();
        }}
      />
    </div>
  );
}

export function TrusteeSidebar() {
  const badgeCounts = useNavBadgeCounts();
  const { roles } = useTrusteeSession();
  return (
    <aside
      className="sticky top-0 flex h-screen w-[320px] shrink-0 flex-col overflow-y-auto bg-[color:var(--color-pipeline-brand)] px-4 py-6"
      aria-label="Trustee navigation"
    >
      <div className="w-full shrink-0 pb-[26px]">
        <Logo
          width={116}
          // `Logo` defaults to an inline `style={{ color: brand }}`, which
          // beats a Tailwind text-color className on specificity — override
          // via `style` (same pattern as ConnectWalletModal.tsx on the LP
          // app's dark surface) so the wordmark actually renders white here.
          style={{ color: "var(--color-pipeline-on-dark)" }}
        />
      </div>

      <nav
        aria-label="Trustee sections"
        className="flex w-full flex-1 flex-col items-start overflow-y-auto"
      >
        {navItemsFor(roles).map((item) => (
          <Fragment key={item.path}>
            <NavItem item={item} badgeCount={badgeCounts[item.path]} />
            {DIVIDER_AFTER_PATHS.has(item.path) ? <Divider /> : null}
          </Fragment>
        ))}
      </nav>

      <AccountChip />
    </aside>
  );
}

export default TrusteeSidebar;
