# Design Docs Index

Design documents record non-obvious architectural decisions: the context, decision, rationale, and consequences. Read these before modifying the components they describe.

## Format

```markdown
## Context
What problem is being solved.

## Decision
What was chosen.

## Rationale
Why this approach over alternatives.

## Consequences
What this enables and what it constrains.
```

## Entries

| Document | Topic | Status |
|----------|-------|--------|
| [core-beliefs.md](./core-beliefs.md) | Agent-first operating principles | ✅ Current |
| [split-rail-architecture.md](./split-rail-architecture.md) | Cash rail vs token rail separation | ✅ Current |
| [relayer-security-model.md](./relayer-security-model.md) | Relayer MPC permission scoping | ✅ Current |
| [whitelist-enforcement-model.md](./whitelist-enforcement-model.md) | PLUSD transfer restriction design | ✅ Current |
| [multi-chain-kyc-sharding.md](./multi-chain-kyc-sharding.md) | Per-chain sharding of `lp_profiles` and `kyc_outbox` | ✅ Current |
| [trustee-dashboard-v3-design-assignment.md](./trustee-dashboard-v3-design-assignment.md) | Trustee Dashboard Design Assignment v3 source brief | ✅ Current |
| [mcp-test-env.md](./mcp-test-env.md) | Read-only MCP server for the test environment and devops checklist | 📝 Draft |
| [kyt-verdict-defaults.md](./kyt-verdict-defaults.md) | KYT verdict defaults: owner decisions on irreversibility and re-screening (#2323); the Crystal/Elliptic threshold parts are historical | ✅ Current (Crystal/Elliptic parts historical) |
