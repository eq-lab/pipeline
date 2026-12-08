# AGENTS

This file is the map, not the encyclopedia. It defines the harness engineering process — the strict workflow that all coding agents follow.

## Start here

Before doing anything, orient yourself:

1. Read [`ARCHITECTURE.md`](./ARCHITECTURE.md) for domain boundaries, allowed dependency directions, and provider entry points.
2. Check [GitHub Issues](https://github.com/eq-lab/pipeline/issues) for existing work — your task may already be defined.
3. Check [`docs/exec-plans/active/`](./docs/exec-plans/active/) for in-flight plans — your task may already have a plan.
4. Treat `docs/` as the source of truth for product, design, planning, and operational knowledge.
5. Prefer progressive disclosure: open only the documents needed for the current task.

## Navigation

Planning & tracking:

- [GitHub Issues](https://github.com/eq-lab/pipeline/issues) — team backlog and task board (use `/issue` skill to manage)
- [`docs/ISSUE_PROTOCOL.md`](./docs/ISSUE_PROTOCOL.md) — agent-agnostic issue/label contract (canonical)
- [`docs/exec-plans/active/`](./docs/exec-plans/active/) — in-flight work with progress and decision logs
- [`docs/exec-plans/completed/`](./docs/exec-plans/completed/) — archived execution plans
- [`docs/exec-plans/known-bugs.md`](./docs/exec-plans/known-bugs.md) — bugs found during development, not yet fixed
- [`docs/exec-plans/tech-debt-tracker.md`](./docs/exec-plans/tech-debt-tracker.md) — known gaps and cleanup work

Product & design:

- [`docs/user-docs/index.md`](./docs/user-docs/index.md) — user-facing documentation (lenders, borrowers, security)
- [`docs/product-specs/index.md`](./docs/product-specs/index.md) — product intent and feature specs
- [`docs/design-docs/index.md`](./docs/design-docs/index.md) — design catalog and verification status
- [`docs/design-docs/core-beliefs.md`](./docs/design-docs/core-beliefs.md) — agent-first operating principles
- [`docs/product-specs/user-stories.md`](./docs/product-specs/user-stories.md) — testable user stories (E2E/QA acceptance criteria)
- [`docs/letters-of-credit/index.md`](./docs/letters-of-credit/index.md) — on-chain letters of credit research (exploratory, pre-spec)

Operational:

- [`docs/PLANS.md`](./docs/PLANS.md) | [`docs/PRODUCT_SENSE.md`](./docs/PRODUCT_SENSE.md) | [`docs/QUALITY_SCORE.md`](./docs/QUALITY_SCORE.md) | [`docs/RELIABILITY.md`](./docs/RELIABILITY.md) | [`docs/SECURITY.md`](./docs/SECURITY.md) | [`docs/FRONTEND.md`](./docs/FRONTEND.md) | [`docs/frontend/index.md`](./docs/frontend/index.md) | [`docs/STORIES.md`](./docs/STORIES.md) | [`docs/e2e.md`](./docs/e2e.md)

Reference:

- [`docs/references/index.md`](./docs/references/index.md) — external references and vendor documentation pointers
- [`docs/generated/`](./docs/generated/) — generated reference material (schema dumps, codegen output)

## Workflow

Every piece of dev work is a **sub-issue of an epic**, tracked per [`docs/ISSUE_PROTOCOL.md`](./docs/ISSUE_PROTOCOL.md) — issue types, labels, statuses, and claiming all live there. The manager skill ([Codex](./.codex/skills/manager/SKILL.md) · [Claude](./.claude/skills/manager/SKILL.md)) drives tasks end-to-end and parks anything that needs a human (`needs-feedback` label) without stalling.

- **Backend** (`backend` label) — plan → park for human plan feedback → implement → PR.
- **Frontend** (`frontend` label) — plan (gate only on planner Open Questions) → implement → PR. **No testing phase.**
- **Trivial frontend** (`frontend` + `trivial`) — implement → PR → manager admin-merge after explicitly green CI.
- **QA** (`qa` label) — one issue per epic; runs when a human flips it to `backlog`, or automatically as the **final pass** once all other sub-issues of the epic are closed. The QA agent executes the epic's user-stories docs, verifies against the epic's Figma references, and files bugs.

When uncertain about frontend vs. backend, label it `backend`. Per-flow specifics live in the manager skill ([Codex](./.codex/skills/manager/SKILL.md) · [Claude](./.claude/skills/manager/SKILL.md)).

## Rules

### Language

- **All repository content is in English**: code, code comments, docs, specs, commit messages, branch names, PR titles and bodies, issues, issue and PR comments (including agents' questions to humans and pause reasons), labels. Chat with a person may use their language; anything written to the repository or to GitHub is English.

### Git

- NEVER commit or push directly to `main`. All changes reach `main` only through a PR from a feature branch.
- Create a feature branch for every task: `feat/`, `fix/`, `docs/`, `chore/` prefixes.
- Push the branch, open a PR, and wait for review before merging.
- **Merge policy.** Backend (Flow A) and frontend (Flow B) PRs are human-merge only. The `manager` skill is authorized to admin-merge in two cases: its own trivial-frontend (Flow C) PRs, and the docs-only QA PR raised at the end of the QA flow. In both, it uses `gh pr merge --admin --squash --delete-branch` — the repo's branch protection requires an approval review, and `--admin` bypasses that gate. CI/CD checks are NOT bypassed; the manager polls until every check is green before merging (see the manager skill for [Codex](./.codex/skills/manager/SKILL.md) or [Claude](./.claude/skills/manager/SKILL.md)). Outside those two cases, never admin-merge or otherwise bypass branch protection without explicit human direction.

### Worktrees

Parallel branches use git worktrees as sibling directories of the main checkout. Use `scripts/wt`:

```bash
scripts/wt new <branch>      # create ../pipeline-<branch>, symlink .env, yarn install
scripts/wt rm  <branch>      # remove the worktree (branch is preserved)
scripts/wt ls                # alias for git worktree list
```

`.env` is symlinked from the main worktree so all branches share dev credentials — edit once, all worktrees see it. `node_modules` is per-worktree (yarn `nodeLinker: node-modules`); the shared `.yarn/cache` keeps installs fast.

### Package manager

This repo uses Yarn 4 (`"packageManager": "yarn@4.13.0"`) only. `pnpm` and `npm` commands do not work here; ignore them in older docs (`npx tsx scripts/*.ts` is fine, and `yarn lint:docs`-style package scripts are equivalent). Frontend, from the repo root:

- Lint: `yarn workspace @pipeline/frontend lint`
- Typecheck: `yarn workspace @pipeline/frontend exec tsc -b`
- All unit tests: `yarn workspace @pipeline/frontend test`
- One test file: `yarn workspace @pipeline/frontend test src/path/to/file.test.ts`

### Lint & style

- The Rust toolchain is pinned in `rust-toolchain.toml` (CI workflows match it). Bump it deliberately in its own PR, together with any lint sweep it needs.
- After any Rust change, run `cargo clippy --all -- -D warnings` and verify it passes.
- After any TypeScript change, run `npx tsx scripts/lint-docs.ts` to validate documentation structure, and `npx tsx scripts/lint-comments.ts` (UI packages) to catch spec-style comments; shrink `scripts/lint-comments.baseline.json` whenever you touch a file it lists.
- Never commit code that fails linting. Fix all errors before committing.
- Comment-less code: at most one 2–3-line spec-pointer header per file, nothing else — no field/function JSDoc, no body or test comments. Substance belongs in the referenced spec; rationale in the plan, issue, or commit message.

### Docs-first

- Skills that inspect or test product behavior must read the relevant product spec before executing.
- Documentation leads, code follows.

### Bug tracking

- If you discover a bug unrelated to the current task, log it in [`docs/exec-plans/known-bugs.md`](./docs/exec-plans/known-bugs.md) with date, location, symptom, root cause, and any workaround. Do not fix it inline.

### Tech debt

- If you take a shortcut or notice a structural gap, log it in [`docs/exec-plans/tech-debt-tracker.md`](./docs/exec-plans/tech-debt-tracker.md). Don't fix inline.

## Meta

- Keep this file under 100 lines. Put detailed guidance in the relevant `docs/` file.
- Update docs when behavior, product decisions, or architectural rules change.
