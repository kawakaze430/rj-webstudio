## Summary

<!-- Describe what this PR implements or fixes. -->
<!-- Tracker reference: ALWAYS use `Part of #1` or `Part of #2`. NEVER use `Closes #1/#2` or `Fixes #1/#2`. -->

Part of #

## Acceptance Evidence

| Layer                                          | Deliverable / File Paths | Verification Proof |
| ---------------------------------------------- | ------------------------ | ------------------ |
| Layer 1: Prisma / SQL / Repositories           |                          |                    |
| Layer 2: Domain / Real Crypto / Resilience     |                          |                    |
| Layer 3: Server Auth / Zod REST + Slug Aliases |                          |                    |
| Layer 4: Mounted Remix UI + Regression Tests   |                          |                    |

## Before-Fix / Negative-Case Proof

<!-- Document concrete negative-case tests (e.g., spoofed x-tenant-id/x-actor-id/x-actor-roles/x-actor-permissions headers rejected with 401/403, invalid Zod payloads rejected with 400/422, cross-tenant access denied) and before-fix failure reproduction where applicable. -->

- **Spoofed / Missing Auth:**
- **Cross-Tenant / Permission Denial:**
- **Invalid Payload / Edge Case:**

## Exact Verification Commands & Results

```bash
pnpm --filter @webstudio-is/prisma-client exec prisma validate
pnpm exec oxfmt --check
pnpm exec oxlint --deny-warnings
tsc --noEmit
vitest run --reporter=json --outputFile=test-report.json
node scripts/ci/verify-pr-evidence.mjs --test-report test-report.json --diff pr.diff
```

<!-- Paste concise pass/fail results and test counts (passed / failed / skipped) below: -->

- `prisma validate`:
- `oxfmt --check`:
- `oxlint --deny-warnings`:
- `tsc --noEmit`:
- `vitest run --reporter=json`:
- `verify-pr-evidence.mjs`:

## Production & Governance Checklist (All 8 Items Required)

- [ ] **1. Prisma Schema & Migrations:** All runtime persistence uses PostgreSQL via Prisma models and SQL migrations (zero in-memory `Map`/array runtime stores).
- [ ] **2. Real Cryptography & Resilience:** Cryptographic operations use real Node.js `crypto` primitives and mutations implement proper error/resilience handling.
- [ ] **3. Fail-Closed Server Auth:** All protected routes enforce `apps/builder/app/services/r05-auth-guard.server.ts` and never trust spoofable raw headers (`x-tenant-id`, `x-actor-id`, `x-actor-roles`, `x-actor-permissions`).
- [ ] **4. Mounted Interactive Remix UI:** User-facing features include a mounted interactive Remix CRUD workspace UI route.
- [ ] **5. Zero Skipped Tests & Negative Coverage:** Automated tests pass with 0 skipped/focused tests and include negative-case regression coverage.
- [ ] **6. Lint, Format, Typecheck & Evidence Gate:** `oxfmt --check`, `oxlint --deny-warnings`, `tsc --noEmit`, and `scripts/ci/verify-pr-evidence.mjs` all pass without modifying `.oxlintrc.json`.
- [ ] **7. Master Tracker Safety:** PR description and commits use `Part of #1` / `Part of #2` only (NO `Closes #1/#2` or `Fixes #1/#2`).
- [ ] **8. Draft-Until-Ready Policy:** PR remained in Draft until all 4 layers and verification checks were 100% complete.
