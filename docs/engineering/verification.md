# Engineering Verification & Production Readiness Standard

This document defines the exact local and CI verification baseline, the 4-layer 100% production completion checklist, and the master issue tracker safety rules for `kawakaze430/rj-webstudio`.

## 1. Exact Local & CI Baseline Commands

Every feature branch and pull request MUST run and pass the full verification suite below before moving out of Draft status or requesting review:

```bash
# 1. Validate Prisma schema and PostgreSQL model integrity
pnpm --filter @webstudio-is/prisma-client exec prisma validate

# 2. Check formatting (no unformatted files)
pnpm exec oxfmt --check

# 3. Run linter with zero-warning tolerance
pnpm exec oxlint --deny-warnings

# 4. Type-check across the workspace without emitting artifacts
tsc --noEmit

# 5. Execute unit, integration, and negative-case regression tests with JSON report output
vitest run --reporter=json --outputFile=test-report.json

# 6. Run fail-closed PR evidence, diff, and test-report verification gate
node scripts/ci/verify-pr-evidence.mjs \
  --test-report test-report.json \
  --diff pr.diff
```

> **Note:** In CI (`.github/workflows/rj-webstudio-verification-gate.yml`), `pr.diff` is generated against the PR base branch and passed directly alongside the `vitest` JSON report to `scripts/ci/verify-pr-evidence.mjs`. Any missing report, skipped test, forbidden shortcut in the diff, or failing check fails closed.

## 2. 4-Layer 100% Production Completion Checklist

No feature is considered complete until all four production layers are implemented, wired end-to-end, and verified with automated tests.

### Layer 1: Prisma / SQL / Repositories
- [ ] All runtime state is persisted in PostgreSQL via Prisma models in the `@webstudio-is/prisma-client` schema and accompanied by deterministic SQL migrations.
- [ ] Zero volatile in-memory `Map`, `Set`, or module-level array stores are used for runtime application data.
- [ ] Queries enforce tenant/project scoping, proper foreign keys, and indexes on lookup and filter columns.
- [ ] Data access is encapsulated in dedicated repository modules with clean pagination, transactional boundaries where required, and deterministic error mapping.

### Layer 2: Domain / Real Crypto / Resilience
- [ ] Core business logic lives in typed domain service modules decoupled from HTTP/Remix transport handlers.
- [ ] Any cryptographic operations (token signing, webhook signatures, secret hashing, encryption at rest) use real Node.js `crypto` primitives (e.g., HMAC-SHA256, AES-256-GCM, `scrypt`/`pbkdf2`, `crypto.timingSafeEqual`)—never hardcoded secrets, base64-only obfuscation, or stubbed validators.
- [ ] External calls and critical mutations implement resilience patterns: strict timeouts, bounded retries or idempotency keys where appropriate, and structured error handling without silent catch blocks.

### Layer 3: Real Server Auth / Zod REST Routes + Roadmap Slug Aliases
- [ ] All protected routes authenticate callers through the verified server-side guard (`apps/builder/app/services/r05-auth-guard.server.ts`).
- [ ] Raw identity and privilege headers (`x-tenant-id`, `x-actor-id`, `x-actor-roles`, `x-actor-permissions`) are NEVER trusted for authorization or tenant resolution; unauthenticated or unauthorized requests fail closed with `401`/`403`.
- [ ] Request bodies, query parameters, path parameters, and structured payloads are validated with strict Zod schemas, returning structured `400`/`422` errors on invalid input.
- [ ] REST endpoints expose canonical routes AND any required roadmap slug aliases so both versioned/internal paths and documented roadmap slugs resolve consistently.

### Layer 4: Mounted Interactive Remix UI + Positive/Negative Regression Tests
- [ ] Every user-facing feature ships with a mounted, interactive Remix CRUD workspace UI route (create, read/list, update, delete/action states, loading/empty/error feedback) reachable from application navigation.
- [ ] Automated tests cover both **positive paths** (happy-path CRUD, persistence, domain behavior, UI/loader/action integration) and **negative paths** (spoofed headers rejected, missing/invalid auth rejected, cross-tenant access denied, malformed Zod payloads rejected, not-found and conflict handling).
- [ ] Test suite runs with **0 skipped** (`test.skip`, `describe.skip`, `it.todo`) and **0 focused** (`test.only`, `describe.only`) tests.

## 3. Master Tracker Safety Rule

Repository-wide roadmap and batch tracking is anchored to master issues `#1` and `#2`.

- **ALWAYS** reference master trackers using non-closing links:
  - `Part of #1`
  - `Part of #2`
- **NEVER** use GitHub auto-closing keywords with master trackers in commit messages or PR descriptions:
  - Forbidden: `Closes #1`, `Closes #2`, `Fixes #1`, `Fixes #2`, `Resolves #1`, `Resolves #2`.
- Using an auto-closing keyword against `#1` or `#2` is a policy violation that must be blocked in review and CI.
