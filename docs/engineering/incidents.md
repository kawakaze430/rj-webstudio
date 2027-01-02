# Engineering Incident & Root-Cause Catalog

This document records durable, systemic engineering defects discovered during the audit of `kawakaze430/rj-webstudio` pull requests `#3`–`#42` and the baseline repository configuration. Each entry documents the root cause, impact, affected scope, and the permanent prevention control now enforced in the repository.

---

## INC-001: Volatile In-Memory `Map`/Array Runtime Stores

- **Root Cause:** Feature implementations across early PRs substituted module-level JavaScript `Map` objects and arrays for PostgreSQL persistence, omitting Prisma schema models, SQL migrations, and repository queries.
- **Impact:** All created records, configurations, and workflow states were lost on server restart, could not be shared across horizontally scaled instances, and failed multi-tenant durability and relational integrity requirements.
- **Affected Scope:** `kawakaze430/rj-webstudio` PRs `#3`–`#42` (runtime service and route state modules).
- **Permanent Prevention Control:**
  - Enforced Layer 1 Prisma/PostgreSQL requirement in `AGENTS.md`, `CONTRIBUTING.md`, and `docs/engineering/verification.md`.
  - Mandatory `pnpm --filter @webstudio-is/prisma-client exec prisma validate` check in `.github/workflows/rj-webstudio-verification-gate.yml`.
  - Diff scanning in `scripts/ci/verify-pr-evidence.mjs` to flag and reject volatile in-memory runtime store patterns in production routes/services.
  - Mandatory PR checklist attestation for Prisma schema and migration coverage in `.github/pull_request_template.md`.

---

## INC-002: Spoofable Raw Identity and Role Headers

- **Root Cause:** API route handlers read caller identity, tenant scope, roles, and permissions directly from untrusted HTTP request headers (`x-tenant-id`, `x-actor-id`, `x-actor-roles`, `x-actor-permissions`) without verified server-side session, JWT, or API-key credential extraction.
- **Impact:** Any unauthenticated or low-privilege client could forge arbitrary tenant IDs, actor IDs, or administrative roles via HTTP headers, causing complete authentication bypass and cross-tenant data exposure.
- **Affected Scope:** `kawakaze430/rj-webstudio` PRs `#3`–`#42` (server route loaders/actions and authorization helpers).
- **Permanent Prevention Control:**
  - Centralized, fail-closed server-side authentication and authorization guard at `apps/builder/app/services/r05-auth-guard.server.ts`, protected by `CODEOWNERS` under `@kawakaze430`.
  - Strict prohibition of trusting raw `x-tenant-id`, `x-actor-id`, `x-actor-roles`, and `x-actor-permissions` headers in `AGENTS.md` and `docs/engineering/verification.md`.
  - Automated diff inspection in `scripts/ci/verify-pr-evidence.mjs` and mandatory negative-case regression tests verifying that spoofed headers are rejected (`401`/`403`).

---

## INC-003: Shared-File `.oxlintrc.json` Merge-Conflict Cluster

- **Root Cause:** Forty concurrent feature PRs independently modified the shared root `.oxlintrc.json` configuration file (adding rule overrides or ignores per feature) instead of conforming to the baseline lint configuration.
- **Impact:** Every merge invalidated the remaining open PRs, creating a cascading 40-PR merge-conflict bottleneck and weakening lint enforcement across the repository.
- **Affected Scope:** `kawakaze430/rj-webstudio` PRs `#3`–`#42` and root `.oxlintrc.json`.
- **Permanent Prevention Control:**
  - Feature PRs are prohibited from modifying shared lint/tooling configs (`.oxlintrc.json`) to silence warnings; all code must pass `pnpm exec oxlint --deny-warnings` cleanly against the baseline config.
  - Standing rule codified in `AGENTS.md` and `CONTRIBUTING.md`, paired with isolated feature branch batching (`prod/batch-<N>-r05-fXX-fYY`).

---

## INC-004: Missing Mounted Interactive Remix CRUD Workspace UI Pages

- **Root Cause:** Feature PRs shipped backend REST endpoints and isolated helper modules without creating or mounting interactive Remix UI routes for end users to inspect, create, update, or manage the feature in the builder workspace.
- **Impact:** Features were unreachable from the application UI, leaving half-built API-only slices that failed end-to-end product acceptance and could not be operated by users without raw HTTP tooling.
- **Affected Scope:** `kawakaze430/rj-webstudio` PRs `#3`–`#42` (missing Remix route modules and workspace navigation mounts in `apps/builder/app/routes/`).
- **Permanent Prevention Control:**
  - Layer 4 production requirement in `docs/engineering/verification.md` and `AGENTS.md` mandating mounted interactive Remix CRUD workspace UI pages for every user-facing feature.
  - Explicit UI mount verification item in `.github/pull_request_template.md` and evidence checks in `scripts/ci/verify-pr-evidence.mjs`.

---

## INC-005: Missing Fail-Closed PR Evidence, Diff, and JSON Test-Report CI Gate

- **Root Cause:** The baseline repository lacked an automated CI gate that validated structured Vitest JSON test output (ensuring zero failures and zero skipped tests), inspected PR diffs for forbidden shortcuts, and verified PR template acceptance evidence before merge.
- **Impact:** Incomplete PRs with skipped tests, missing negative-case proofs, volatile stores, spoofable auth headers, or unverified claims could pass basic checks and reach `main`.
- **Affected Scope:** Baseline repository CI configuration and all PRs (`#3`–`#42`) prior to Phase 0 governance.
- **Permanent Prevention Control:**
  - Added `scripts/ci/verify-pr-evidence.mjs` to enforce fail-closed validation of `--test-report` JSON output and `--diff` contents.
  - Added `.github/workflows/rj-webstudio-verification-gate.yml` as a required CI workflow.
  - Added `ci/protect-main.sh` to enforce required status checks and `CODEOWNERS` review on `main`, and protected all CI/governance paths in `CODEOWNERS` under `@kawakaze430`.
