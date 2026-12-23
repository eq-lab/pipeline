# FRONTEND

## Visual direction

Clean, professional financial interface. Priority: data density and clarity over decoration. Operators and LPs need to trust the numbers they see.

## Typography

Two self-hosted typefaces (declared as `@font-face` in `packages/ui/src/styles/theme.css`):

- **Besley** (display serif, SIL OFL 1.1) — weights 400 and 700, available via `font-display` Tailwind utility.
- **Graphik LC** (body sans, Type Today commercial license) — weights 400, 400-italic, and 500, available via `font-body` Tailwind utility.

The `.woff2` files live in `packages/ui/src/assets/fonts/` and are referenced by relative URL from the `@font-face` rules in `theme.css`. To add a new weight: drop the `.woff2` into `packages/ui/src/assets/fonts/`, add a matching `@font-face` block in `packages/ui/src/styles/theme.css` (with the right `font-family`, `font-weight`, `font-style`, and `font-display: swap`), and — if the new weight needs a semantic alias — extend the `--font-weight-*` tokens in the same file.

## Design tokens

All design tokens are declared as CSS custom properties inside a Tailwind v4 `@theme { … }` block in `packages/ui/src/styles/theme.css`. Token groups:

- **Color** (`--color-pipeline-*`) — background, surface, promo, brand, CTA, ink, and border values sourced from Figma frame `1497-94556`. Two content tiers per semantic, by Figma namespace: `content/*` (`--color-pipeline-negative` `#c0392b`, `--color-pipeline-positive` `#1a6600`) for status text and check glyphs, and `content-test/*` (`--color-pipeline-negative-strong` `#b20000`, `--color-pipeline-positive-strong` = `--color-pipeline-positive-primary` `#208000`) for the KYB/auth form error and notified states (issues #1248, #1253; Figma nodes `6486:81595`, `6486:81764`). `--color-pipeline-negative-secondary` (`rgb(178 0 0 / 0.16)`, the `-strong` red at 16 % alpha) is the invalid-field fill. Form inputs and error lines use `-strong`; status labels use the base token. Resolved by decision in #1677 (tech-debt TD-59, TD-68); the `:root` and `@theme` blocks in `theme.css` are both required (runtime vars vs Tailwind utility generation).
- **Typography** (`--text-pipeline-*`, `--font-weight-*`, `--tracking-pipeline-*`) — font-size/line-height pairs, semantic weight aliases (regular/medium/emphasized/bold), and label tracking.
- **Radii** (`--radius-pipeline-*`) — card (4px), card-sm (6px, segmented tab container, Figma `radius/radius-xl` node 3283:14480), card-lg (16px), button (4px), and pill (9999px) radii.
- **Spacing** — Tailwind v4 default 4px numeric scale; no semantic aliases.

Rule: components must not inline raw hex codes. All color, radius, and typography values are consumed through Tailwind utilities (`bg-pipeline-paper`, `text-pipeline-ink`, `rounded-pipeline-card`, `font-display`, etc.).

The integration point is `packages/frontend/src/index.css`, which imports `@pipeline/ui/styles/theme.css` and adds an `@source` directive so Tailwind v4 scans `packages/ui/src` for utility class names. `packages/frontend/src/routes/index.tsx` carries a token-styled smoke probe that exercises color, typography, and radius tokens until the real WelcomeScreen lands (component issues #42–#49).

Storybook `Foundation/Tokens` (`packages/ui/src/foundation/Tokens.stories.tsx`) is the visual review surface for these tokens: stories `Colors`, `TypeRamp` and `Radii` list every `--color-pipeline-*`, `--text-pipeline-*` (size / line-height) and `--radius-pipeline-*` token, parsed from the `@theme` block of `theme.css` so new tokens appear automatically. Swatches paint `var(--token)`, so they show what the browser resolves; `var()` aliases also print the resolved colour. Font weights, tracking and font families are out of scope (see `Foundation/Typography`).

## Component workshop

Storybook lives in `packages/ui/.storybook/` and is launched with:

```bash
yarn workspace @pipeline/ui storybook        # dev server on http://localhost:6006
yarn workspace @pipeline/ui build-storybook  # static export → packages/ui/storybook-static/
```

Each Phase-3 component issue ships a `.stories.tsx` file alongside the component. The Storybook setup uses `@storybook/react-vite` (reusing the existing Vite 6 + Tailwind v4 config) and includes `@storybook/addon-docs` and `@storybook/addon-a11y` from day one.

## Component library / design system

TBD — evaluate Shadcn/ui (headless, Tailwind-based) or Radix UI primitives. Decision to be made before frontend sprint begins. Add a tech-debt entry if not resolved before Phase 1 implementation.

### Button (`packages/ui/src/components/Button/Button.tsx`)

Five variants (`primary-dark`, `primary-blue`, `secondary`, `circular-blue`, `toast-action`). Rectangular variants (`primary-dark`, `primary-blue`, `secondary`) additionally accept a `size` prop:

- `"default"` (omitted) — 48px tall, as per the standard Figma spec.
- `"compact"` — 32px tall with tighter horizontal padding (6px box + 4px inner label). Used for inline banner CTAs (Figma node 1994-7226). Radius and colours are unchanged.

## Code structure rules

These rules apply to everything under `packages/frontend/` and `packages/ui/`. They exist so a reader can find the logic, the view, or the shared utility without spelunking — and so reused code earns the testing it deserves.

1. **One component per file.** A file exports exactly one React component. Co-located children (small layout subcomponents that are not used elsewhere) are still each in their own file. The file name matches the component name (`StakeCard.tsx` exports `StakeCard`, etc.).

2. **Separate view from logic via a co-located hook.** A component's `.tsx` file is JSX-and-styling only. Any non-trivial state, derivation, side effect, or external integration lives in a `useXxx` hook next to the component (`StakeCard.tsx` + `useStakeCard.ts`). The view calls the hook and renders. This keeps components diff-friendly under UX review, makes the logic unit-testable without a DOM, and gives reviewers one place to look for behaviour.

3. **Extract common utils — and always test them.** When the same helper (formatter, parser, predicate, comparator, mock-resolver, etc.) is needed in two or more places, lift it into a dedicated `utils/` module and import it from there. Every extracted util ships with a unit test in the same commit. Inline duplication is a code smell; an untested util is a regression waiting to happen.

4. **Catalogue every extracted util.** Each shared util is listed in [`docs/frontend/utils.md`](./frontend/utils.md) with its import path and a one-line description. The PR that introduces or moves a util updates this catalogue in the same commit.

5. **Catalogue every reused hook.** Each hook used by two or more components (or intended for reuse) is listed in [`docs/frontend/hooks.md`](./frontend/hooks.md) with its import path and a one-line description. Component-local hooks following rule 2 (e.g. `useStakeCard`) stay out of this list; the catalogue is for genuinely shared hooks.

6. **Comments describe code; specs describe behavior.** An inline comment exists to explain a non-obvious piece of *code* — a workaround, a subtle ordering constraint, a why-not, a browser/chain quirk. It stays short. Anything that describes *what the feature or flow must do* — architecture, layout/typography rules, Figma bindings, state machines, business logic, cross-chain flow shape — is a **spec**, and specs live in docs, not in a docblock. The test: if you could hand the comment to a designer or PM as a description of intended behavior, it belongs in a doc.

   - **Cross-cutting design/token behavior** → this file (`docs/FRONTEND.md`), e.g. the "Typography token responsive behavior" note below.
   - **Per-area architecture and flow specs** → a topic doc under `docs/frontend/` (e.g. [`wallet-flows.md`](./frontend/wallet-flows.md), [`dashboard-components.md`](./frontend/dashboard-components.md), [`trustee-flows.md`](./frontend/trustee-flows.md)), linked from [`docs/frontend/index.md`](./frontend/index.md).
   - **Shared helpers / hooks** → already covered by rules 3–5 (`utils.md` / `hooks.md`).

   When you move a spec out of the source, leave at most a one-line pointer to the doc (e.g. `// spec: docs/frontend/wallet-flows.md#deposit-adapter`), and extract-then-trim — a comment is only deleted once its content lives in a doc, never trimmed on the hope of documenting it later.

   **Mechanical guard (#1355, `scripts/lint-comments.ts`).** Run as `yarn lint:comments`, in the pre-commit hook and in CI over `packages/{frontend,trustee,ui}/src` (`*.ts`/`*.tsx`, excluding generated and `.d.ts` files). It inspects real comments only (TypeScript scanner — string literals and JSX attributes such as `data-node-id` never count) and errors on two things: a **header docblock** (the comment run before the first statement) longer than 3 lines that carries no `spec:` pointer, and a **Figma node id** (`1497:94565` / `1497-94565` as a standalone token) in any comment line that is not a `spec:` pointer (doc anchors legitimately embed node ids). The rule ratchets rather than flag-days: `scripts/lint-comments.baseline.json` lists the files that already violated it when the guard landed (per-file header length and node-id count); a baselined file only errors when it gets worse, a file that improves must shrink its entry (`npx tsx scripts/lint-comments.ts --update-baseline`, commit the smaller baseline — the lint fails on a stale entry so the debt can only go down), and any file not in the baseline is held to the full rule. When you touch a baselined file, move its header prose into the owning `docs/frontend/*.md` section and leave the one-line pointer.

See [`docs/frontend/index.md`](./frontend/index.md) for the catalogue index.

## Toast notifications

Transient global feedback is rendered by `<ToastProvider>` in the bottom-right corner of the viewport (stack at `z-[10000]`, above the `z-[9999]` modal scrims, so a toast raised from inside a modal is visible). The imperative `useToast()` hook (imported from `@/lib/toast`) is the canonical surface for emitting notifications from page components.

**Rule:** toast emissions always live at the call site (e.g. the page component that owns the write hook), never inside the hook itself. The hook stays generic; the page decides what copy to show.

```ts
const toast = useToast();

// Pending — sticky until updated/dismissed.
toast.show({ id: "deposit-tx", tone: "pending", title: "Sending…" });

// Terminal — auto-dismisses after 5 s.
toast.update("deposit-tx", {
  tone: "success",
  title: "Deposit submitted",
  action: { label: "View", onClick: () => navigate({ to: "/transactions" }) },
});
```

See [`docs/frontend/hooks.md`](./frontend/hooks.md) for the full `useToast` API reference.

## Application structure

File-based routing is provided by [TanStack Router](https://tanstack.com/router) (`@tanstack/react-router`). Route files live in `packages/frontend/src/routes/`. The plugin (`@tanstack/router-plugin`) auto-generates `src/routeTree.gen.ts` on every `vite build` / `vite dev` run; that file is committed (so `tsc` works on a fresh clone without first running the dev server / build) but must not be edited manually.

Single SPA for the LP-facing app, gated by wallet connection (WalletConnect v2 / Reown AppKit) at `/`.

There are now **two separate Vite apps** in this workspace, each with its own entrypoint, port, and deploy image — they share `@pipeline/ui` (design tokens/components), the runtime-env-via-`window.__ENV__` mechanism, and (since #791) the wallet-connect slice in `@pipeline/wallet-connect`:

| App                 | Package             | Dev port | Docker target |
| ------------------- | -------------------- | -------- | -------------- |
| LP frontend         | `packages/frontend`  | 5173     | `frontend`      |
| Trustee admin panel | `packages/trustee`   | 5174     | `trustee`       |

The Trustee panel (epic #775, spec #453) is the Pipeline Trust Company's operational action surface — origination approval, cash movement, lifecycle, default management, and monitoring. #791 wired its sign-in flow to the backend signature-auth contract (`docs/product-specs/api-authorization.md`): wallet connect → challenge → sign → verify → JWT bearer session, with route gating on every other route. The remaining Type 1-4 flow surfaces are still placeholder routes, pending epic #775's per-flow sub-issues.

`packages/wallet-connect` (`@pipeline/wallet-connect`) is a **new shared workspace package** (source-only, like `@pipeline/ui` — no build step, consumed directly by each app's own Vite/tsc) holding the minimal wallet-connect slice both apps need: EVM (wagmi/viem/Reown AppKit) and Stellar (`@creit.tech/stellar-wallets-kit`) connect/disconnect/address, the shared `ConnectWalletModal` picker, provider mounting, and message-signing (`signMessage`, EVM `personal_sign` / Stellar SEP-0053) used by the Trustee's auth flow. Its pre-connect gate (`WalletGateContext`) is injectable and defaults to a no-op — the LP app mounts its own `WalletGateProvider` (first-connection terms gate, still LP-local) above it; the Trustee mounts none. The LP frontend's `packages/frontend/src/wallet` still owns its own copy of the overlapping EVM/Stellar connect code (not yet re-pointed at the shared package — tracked as tech debt, TD-35) plus everything Trustee doesn't need (deposit/withdraw/stake contract hooks, the terms gate itself).

### LP Dashboard panels

- Position summary (PLUSD, sPLUSD, net position, yield earned)
- Deposit flow (USDC → PLUSD)
- Staking flow (PLUSD → sPLUSD)
- Withdrawal flow (sPLUSD → PLUSD → queue)
- Transaction history
- Live rate-limit status (current window utilisation, per-LP cap remaining)
- Chainalysis freshness indicator with days remaining

### Operations Console views (role-gated)

| Role       | Views visible                                                                                              |
| ---------- | ---------------------------------------------------------------------------------------------------------- |
| Trustee    | Origination queue, repayment reconciliation, yield attestation approval, loan lifecycle, USYC NAV tracking |
| Team       | Signing queue, compliance review queue, bridge alerts, operator management, operational monitoring         |
| Originator | New origination request, My Requests, My Loans, statistics, notifications                                  |

## Responsive behavior

The home route (`/`) has a designed mobile layout that pixel-matches the Figma mobile frames (402px viewport).

Breakpoint: Tailwind `md` (768px). Below 768px is the mobile layout; 768px and above uses the desktop layout.

**Typography token responsive behavior:** Home card headings step down one type-scale step below the `md` breakpoint to match the mobile Figma type scale. Two mobile-specific tokens cover this step-down: `--text-pipeline-heading-m-mobile` (20px/28px, used by `ConnectWalletPromoCard`, Figma node `1989:9176`) and `--text-pipeline-heading-s-mobile` (18px/28px, used by `StartHereCard` — nodes `1989:9017` disconnected default / `1984:6501` connected — `StakeCard` — nodes `1989:9039` default / `1886:46777` State C splusd — and `EarnedCard` — nodes `1989:9030` default placeholder / `1886:46777` PnL state). At `md` and above the desktop tokens (`heading-m` 28/36 and `heading-s` 20/28) are restored via responsive `md:` utilities.

**Home page mobile layout (below `md`):**

- `TopBar` collapses the inline nav and "Connect Wallet" button into a single hamburger icon button on the right. Tapping the hamburger opens `MobileNavMenu` — a full-width overlay panel listing the four nav destinations (Home / Convert / Earn / Activity) plus a wallet entry point.
- The page body becomes a single-column vertical stack:
  1. `WelcomeHeader` — title only (32px), stats strip hidden.
  2. `ConnectWalletPromoCard` (disconnected) or `PortfolioPlaceholderCard` (connected) — full width, 256px tall.
  3. A flex row: left = `StartHereCard` + `EarnedCard` stacked (`flex-1`); right = `StakeCard` (fixed 189px wide, 224px tall).
  4. `RecentActivityCard`.
  5. `HomeStatsStrip` — horizontally scrollable, at the bottom.
- `QnaSection` is hidden on mobile (`hidden md:block`).
- The 7-column desktop grid `Card` is hidden on mobile (`hidden md:block`).

**Desktop (md and above):**

- `TopBar` shows the inline icon nav and, on the right, the auth entry (Sign Up / Sign In, or the account icon once signed in or wallet-connected — #1362/#1458); hamburger is hidden. Wallet balances live on `/account` and the home cards, not in the header (the former `WalletPill` + `AccountDropdown` were removed by #1362 and deleted in #1575).
- Home page renders a white `Card` with the 7-column grid layout (Figma frame `1497:94556`).
- `WelcomeHeader` shows the 64px title and the stats strip on the right.

**Deposit page (`/deposit`) mobile layout (below `md`):**

- `DepositHeader`: coin icon hidden (`hidden md:block`); heading left-aligned, `heading-m` 28 px / 36 px, Besley Regular (400). Reuses the same `heading-m` token as desktop — no size inversion. (Figma node 1993:7911.)
- At `md+` the coin icon reappears centred above the heading. (Figma node 1498:100130.)

Other routes (stake, transactions, ops) currently use desktop-only layouts. Mobile treatment for these routes is deferred to future issues.

## Real-time updates

- Protocol dashboard panels: poll API every 30 seconds
- Bridge alerts: SSE (Server-Sent Events) or WebSocket push from API
- Security LTV (Stellar): display as of the last API poll; `refresh_pending` shown
- sPLUSD exchange rate: read directly from contract via ethers.js on page load

## Web3 integration

- **Wallet connection:** wagmi + viem + Reown AppKit (WalletConnect v2). All blockchain access
  is wrapped in `packages/frontend/src/wallet/`; see
  `packages/frontend/src/wallet/README.md` for the public API and the
  `pipeline.mock.wallet.*` localStorage mock key schema.
- **Contract reads:** `useContractRead` wrapper in the wallet module (delegates to wagmi's
  `useReadContract`); token metadata + balance + approval via `useEvmToken`.
- **Transactions:** LP signs USDC.approve() + DepositManager.deposit(), sPLUSD.deposit(),
  sPLUSD.redeem(), WithdrawalQueue.requestWithdrawal(), WithdrawalQueue.claim() directly from
  connected wallet via wagmi `useWriteContract` (in future issues that consume `useEvmWallet()`).
- **No proxy:** contract interactions for LPs go direct from browser wallet to chain — no backend relayer.
- **Chain:** Hoodi testnet (chain id 560048) by default; configurable via `VITE_EVM_CHAIN_ID` /
  `VITE_EVM_RPC_URL` at runtime using `vite-plugin-runtime-env`. The id selects an entry of the
  chain registry (`1` = Ethereum mainnet, `560048` = Hoodi; any other id gets a generic
  testnet-styled definition); see
  [`frontend/wallet-flows.md#chain-registry`](./frontend/wallet-flows.md#chain-registry).

## Deployment image and runtime configuration

The production frontend image is built from the root Dockerfile target `frontend`:

```bash
docker build --target frontend -t pipeline-frontend .
```

The image builds `@pipeline/frontend` once, copies the static Vite output into nginx, and serves
the SPA on container port 80. Unknown routes fall back to `index.html`, so direct navigation to
TanStack Router routes returns the application shell instead of nginx 404.

Runtime configuration is injected at container start. The entrypoint writes
`/usr/share/nginx/html/__env.js` as `window.__ENV__ = { ... };`, and `index.html` loads that file
before the Vite module script. This keeps one image promotable across environments; do not rebuild
the image just to change API, chain, contract, or WalletConnect settings.

Supported runtime keys:

| Key                             | Default when unset                           | Stage (Hoodi v5)                             |
| ------------------------------- | -------------------------------------------- | -------------------------------------------- |
| `VITE_API_BASE_URL`             | `http://localhost:8080`                      | set per environment                          |
| `VITE_EVM_CHAIN_ID`             | `560048` (selects the chain-registry entry)  | `560048`                                     |
| `VITE_EVM_RPC_URL`              | `https://ethereum-hoodi-rpc.publicnode.com`  | `https://ethereum-hoodi-rpc.publicnode.com`  |
| `VITE_DEPOSIT_MANAGER_ADDRESS`  | `0x0000000000000000000000000000000000000000` | `0x7A8B7628Cd2DdE7E065F1BB441A0A8AcA993c1a9` |
| `VITE_WITHDRAWAL_QUEUE_ADDRESS` | `0x0000000000000000000000000000000000000000` | `0x369033D21a4A62f837D4eeF9F65407Ae00357e75` |
| `VITE_STAKED_PLUSD_ADDRESS`     | `0x0000000000000000000000000000000000000000` | `0x87CD1002bdB9401423cb50A860314FC8f11440Cd` |
| `VITE_WALLETCONNECT_PROJECT_ID` | `replace-me`                                 | set per environment                          |
| `VITE_EVM_POCKET_ADDRESS`       | `0x0000000000000000000000000000000000000000` | `0x94879aa6A2AC3125b5D62118c954A306C31c0261` (Arbitrum One 42161) |
| `VITE_STELLAR_POCKET_ID`        | empty (unconfigured)                         | `CBPE5TMHQH6GYVVX24QWAPJGQ3OC6HU2VO2L4ZGR333DA4BKXXCE6MNZ` (99000002) |

`VITE_EVM_POCKET_ADDRESS` and `VITE_STELLAR_POCKET_ID` (#1758) are the Pocket targets of the
default-pockets card on `/stake`; a zero / empty value hides the card on that chain.

Local container verification:

```bash
docker run --rm -p 8081:80 \
  -e VITE_API_BASE_URL=http://host.docker.internal:8080 \
  -e VITE_EVM_CHAIN_ID=560048 \
  -e VITE_EVM_RPC_URL=https://ethereum-hoodi-rpc.publicnode.com \
  -e VITE_DEPOSIT_MANAGER_ADDRESS=0x0000000000000000000000000000000000000000 \
  -e VITE_WITHDRAWAL_QUEUE_ADDRESS=0x0000000000000000000000000000000000000000 \
  -e VITE_STAKED_PLUSD_ADDRESS=0x0000000000000000000000000000000000000000 \
  -e VITE_WALLETCONNECT_PROJECT_ID=replace-me \
  pipeline-frontend
```

### Trustee image

The Trustee admin panel image is built the same way from the `trustee` Dockerfile target:

```bash
docker build --target trustee -t pipeline-trustee .
```

It mirrors the frontend image shape (`docker/trustee/nginx.conf` + `docker/trustee/entrypoint.sh`,
static Vite output served on container port 80, SPA fallback to `index.html`). Its runtime-env
surface is intentionally smaller — only the Relayer API base URL is needed at scaffold time (#777);
it grows as Trustee flow sub-issues of epic #775 land.

| Key                                    | Default when unset                          | Stage (Hoodi v5)                                    |
| -------------------------------------- | ------------------------------------------- | --------------------------------------------------- |
| `VITE_API_BASE_URL`                    | `http://localhost:8080`                     | set per environment                                 |
| `VITE_EVM_ENABLED`                     | `false` (Stellar only)                      | unset                                               |
| `VITE_EVM_CHAIN_ID`                    | `560048`                                    | `560048`                                            |
| `VITE_EVM_RPC_URL`                     | `https://ethereum-hoodi-rpc.publicnode.com` | `https://ethereum-hoodi-rpc.publicnode.com`         |
| `VITE_EVM_LOAN_REGISTRY_ADDRESS`       | empty (unconfigured)                        | `0xdF08fdf0f47272a8Ced33A5f913f6C9D179B0231`        |
| `VITE_EVM_LOAN_REGISTRY_READER_ADDRESS` | empty (unconfigured)                       | `PipelineLoanRegistryReader` (Arbitrum One `0xb755a36418f501ab74371EA819D21C4A05e7E8bD`) |
| `VITE_EVM_MINTER_ADDRESS`              | empty (unconfigured)                        | `0x621BaAb0ced6b11f88019582183b081A118755f4`        |
| `VITE_EVM_USDC_ADDRESS`                | empty (unconfigured)                        | set per deploy                                      |
| `VITE_EVM_USDC_CUSTODY_ADDRESS`        | empty (unconfigured)                        | set per deploy                                      |
| `VITE_EVM_ACCESS_MANAGER_ADDRESS`      | empty (unconfigured)                        | `0x3dF345BF5fd3ecB1F8E031B450Ceb2BF7B645992`        |
| `VITE_EVM_DEAL_TOKEN_FACTORY_ADDRESS`  | empty (unconfigured)                        | `0xCf54e4d3ffcfFC663058b6966D9B8578d988eCDC`        |
| `VITE_EVM_SECURITY_REGISTRY_ADDRESS`   | empty (unconfigured)                        | `0xB51E7f13420D106946376A67Fe5921C63B09BE15`        |
| `VITE_EVM_SECURITY_RECORD_NFT_ADDRESS` | empty (unconfigured)                        | `0xf64302337Ad1F5A66b5f023F8ffd26074a68bA09`        |
| `VITE_EVM_START_BLOCK`                 | `0`                                         | `3808700` (worker's `CHAIN_560048_EVM_START_BLOCK`) |
| `VITE_EVM_CAPITAL_WALLET_ADDRESS`      | empty                                       | set per deploy                                      |

The Stage column lists the `hoodi-v5.json` values. Stage today sets `VITE_EVM_CHAIN_ID`, `VITE_EVM_RPC_URL`, `VITE_EVM_LOAN_REGISTRY_ADDRESS`, `VITE_EVM_MINTER_ADDRESS`, `VITE_EVM_ACCESS_MANAGER_ADDRESS` and `VITE_EVM_DEAL_TOKEN_FACTORY_ADDRESS` on the Trustee (argocd `pipeline/test.yaml`, eq-lab/argocd#516 and #517), so EVM draw, the lifecycle writes, Disburse (#1574) and Register debt token (#1892) are configured; the SecurityRegistry, RecordNft and start-block rows are set once the backend reads the deployed Hoodi SecurityRegistry (`f92d719`, 12-field `Terms`; dual-ABI support, #2070). The Risk Council delay is whatever the deployment sets (0 on Hoodi, so EVM Risk Council actions execute immediately through `AccessManager.execute`; Stellar keeps 24 h), see [trustee-flows.md](frontend/trustee-flows.md). Production keeps them empty until the mainnet deployment (#1436).

The two EVM contract addresses must equal the backend's per-chain values:
`CHAIN_<id>_EVM_API_LOAN_REGISTRY_ADDRESS` and `CHAIN_<id>_EVM_INDEXER_MINTER_ADDRESS`.
Empty means unconfigured; EVM flows that need them short-circuit with a "not configured" error.
The Risk Council security page and inspector panel on EVM (#1942) also need the AccessManager, SecurityRegistry and RecordNft addresses; the registry and RecordNft must equal the backend's `CHAIN_<id>_EVM_INDEXER_SECURITY_REGISTRY_ADDRESS` / `_SECURITY_RECORD_NFT_ADDRESS`.
`mutableLoanData` and the other LoanRegistry views are served by `PipelineLoanRegistryReader`, not the registry (#2940): `VITE_EVM_LOAN_REGISTRY_READER_ADDRESS` must equal the worker's `CHAIN_<id>_EVM_INDEXER_LOAN_REGISTRY_READER_ADDRESS`, and every Trustee read of them (`readEvmMutableLoanData`, `readEvmNextRepaymentId`) targets it; `immutableLoanData`, `loanMoney` and the writes stay on the registry. Without it the loan-state reads and EVM payment recording report "not configured".

The Risk Council hub, escalate, reterm and writedown pages and the repayment-recovery dialog on EVM (#1943) use the LoanRegistry, Minter and AccessManager addresses. The recovery list scans `eth_getLogs` from `VITE_EVM_START_BLOCK` in 50 000-block calls, so set it to the LoanRegistry deploy block (the worker's `CHAIN_<id>_EVM_START_BLOCK`); the default `0` scans from genesis (TD-190).

`VITE_EVM_USDC_ADDRESS` is the USDC ERC-20 and `VITE_EVM_USDC_CUSTODY_ADDRESS` is the deposit custody account
(`CHAIN_<id>_EVM_API_CUSTODY_ADDRESSES`). Empty means the Capital Wallet on-chain read shows `—` on an EVM session.

```bash
docker run --rm -p 8082:80 \
  -e VITE_API_BASE_URL=http://host.docker.internal:8080 \
  pipeline-trustee
```

Use a host port that does not conflict with the API dev server. Then check the runtime file and a
direct SPA route:

```bash
curl -s http://localhost:8081/__env.js
curl -i http://localhost:8081/deposit/123
```

The route request should return HTTP 200 with the SPA shell.

## Data fetching

All non-wallet data fetched from `packages/api` REST endpoints. Use SWR or React Query for caching and revalidation. No direct indexer queries from frontend.
