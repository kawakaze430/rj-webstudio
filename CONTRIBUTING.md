# Contributing to `kawakaze430/rj-webstudio`

Thank you for contributing to `rj-webstudio`. All contributions must follow the standards below so every merged change is durable, secure, and verifiable.

## 1. Branch Naming

Create feature batch branches from the latest `main` using the standard format:

```text
prod/batch-<N>-r05-fXX-fYY
```

Examples:

- `prod/batch-1-r05-f01-f04`
- `prod/batch-2-r05-f05-f08`

Do not commit directly to `main`. Avoid modifying shared tooling files (such as `.oxlintrc.json`) inside feature branches.

## 2. Conventional Commits

Use [Conventional Commits](https://www.conventionalcommits.org/) with a clear scope:

- `feat(r05-f01): add Prisma models and CRUD workspace for ...`
- `fix(auth): reject spoofed tenant headers in r05 auth guard`
- `test(r05-f01): add negative-case regression coverage for cross-tenant isolation`
- `docs(engineering): document verification gate and incident catalog`
- `ci(gate): enforce PR evidence and Vitest JSON report validation`

**Master Tracker Rule:** Reference master tracking issues ONLY as `Part of #1` or `Part of #2`. **Never** use `Closes #1`, `Closes #2`, `Fixes #1`, or `Fixes #2` in commit messages or PR descriptions.

## 3. 4-Layer 100% Production Standard

Every feature PR must complete all four layers (detailed in `docs/engineering/verification.md`):

1. **Layer 1 (Prisma / SQL / Repositories):** PostgreSQL models, migrations, indexes, and repository modules—zero volatile in-memory `Map`/array stores.
2. **Layer 2 (Domain / Real Crypto / Resilience):** Typed domain services with real cryptographic primitives and resilient error handling.
3. **Layer 3 (Server Auth / Zod REST Routes + Roadmap Slug Aliases):** Verified fail-closed authentication via `apps/builder/app/services/r05-auth-guard.server.ts`, strict Zod validation, and roadmap slug aliases.
4. **Layer 4 (Mounted Interactive Remix UI + Regression Tests):** Mounted interactive Remix CRUD workspace UI plus positive and negative automated tests with 0 skipped tests.

## 4. Local Verification Before Push

Run the full local verification baseline before pushing your branch:

```bash
pnpm --filter @webstudio-is/prisma-client exec prisma validate
pnpm exec oxfmt --check
pnpm exec oxlint --deny-warnings
tsc --noEmit
vitest run --reporter=json --outputFile=test-report.json
git diff origin/main...HEAD > pr.diff
node scripts/ci/verify-pr-evidence.mjs --test-report test-report.json --diff pr.diff
```

Fix all formatting, lint warnings, type errors, test failures, and evidence-gate violations locally before pushing.

## 5. Pull Request Workflow & Draft Policy

1. **Keep Incomplete PRs in Draft:** Open your PR as a **Draft** while work is in progress. Only convert a PR to **Ready for Review** once all 4 layers are complete, every local verification command passes, and the PR template is fully populated.
2. **Complete the PR Template:** Fill out every section of `.github/pull_request_template.md`, including the Acceptance Evidence table, Before-Fix / Negative-Case Proof, Exact Verification Commands & Results, and all 8 checklist items.
3. **Code Owner Review:** Changes to protected governance, CI, documentation, and auth-guard paths require approval from `@kawakaze430` per `CODEOWNERS`.
4. **Standing Rules:** Read `AGENTS.md` and `docs/engineering/incidents.md` before starting work to avoid repeating audited systemic defects.
