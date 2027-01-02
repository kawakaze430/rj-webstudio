# RJ Webstudio — Standing Engineering & Governance Guide

This pinned issue is the standing engineering contract for all contributors and automated agents working on `kawakaze430/rj-webstudio`. Every pull request targeting `main` must comply with the standards below before merge.

## 1. The 4-Layer 100% Production Standard

All changes merged into `main` must satisfy all four production layers—partial implementations, stubbed handlers, skipped checks, or unverified claims are rejected:

1. **Layer 1 — Architecture & Contract Integrity**
   - Preserve strict TypeScript types and module boundaries (`pnpm check:package-boundaries`).
   - Keep generated API contracts and documentation synchronized (`pnpm check:generated-api`, `pnpm check:generated-docs`).
   - Ship complete, production-ready code with zero placeholder logic, dead branches, or unrequested scope creep.
2. **Layer 2 — Automated Static Analysis, Build & Test Verification**
   - Pass formatting/linting (`pnpm lint`), workspace typechecking (`pnpm -r typecheck`), and full builds (`pnpm build`).
   - Pass all relevant test suites (`pnpm test:packages`, `pnpm test:cli`, `pnpm test:builder:core`, `pnpm test:builder:app`) and add regression tests for new behavior or bug fixes.
3. **Layer 3 — Runtime & End-to-End Evidence**
   - Validate real runtime behavior (E2E/Playwright, CLI execution, visual regression, or targeted integration runs as appropriate for the change).
   - Record exact commands executed and concrete observed outcomes in the PR description.
4. **Layer 4 — Governance, Review & Release Hygiene**
   - All changes land via pull request into `main` with CODEOWNERS review, all review conversations resolved, and linear commit history.
   - Never commit secrets, credentials, or raw tokens anywhere in the repository or CI scripts.

## 2. Tracker Safety (`Part of #1` / `Part of #2`)

Roadmap and umbrella tracking issues (`#1`, `#2`) must remain open across multi-PR delivery:

- **Always** reference umbrella trackers using non-closing links: `Part of #1` or `Part of #2`.
- **Never** use GitHub auto-closing keywords (`Closes #1`, `Fixes #1`, `Resolves #1`, `Closes #2`, `Fixes #2`, `Resolves #2`, or equivalents) against umbrella trackers.
- Use auto-closing keywords only for discrete, single-PR child issues that the pull request completely resolves.

## 3. Required Branch Protection & Status Check

The `main` branch is protected by the `Protect main` GitHub Ruleset (`ci/main-rules.json`), enforcing:

- Pull requests required before merging (no direct pushes to `main`).
- CODEOWNERS review required (`require_code_owner_review: true`) with stale reviews dismissed on new pushes.
- All review conversations resolved prior to merge.
- Linear history required; force-pushes and branch deletion blocked.
- Strict required status check: **`RJ Webstudio Verification Gate`**.

## 4. Fail-Closed PR Evidence Rules (`verify-pr-evidence.mjs`)

The **`RJ Webstudio Verification Gate`** executes `verify-pr-evidence.mjs` in **fail-closed** mode. If required evidence is missing, incomplete, or malformed, the gate fails and blocks merge:

- **No silent bypasses**: Missing sections, empty evidence blocks, or placeholder tokens (`TBD`, `TODO`, `N/A`, unchecked mandatory items) fail the check.
- **Tracker safety enforced**: PR descriptions must link the active tracker (`Part of #1` / `Part of #2`) and must not contain auto-closing keywords targeting umbrella trackers (`#1`, `#2`).
- **Concrete verification proof**: Every PR must include the exact verification commands run and their real pass/fail output—never fabricated or copied from prior runs.
- **Fix the root cause**: Never weaken, skip, or disable `verify-pr-evidence.mjs` to turn a check green; fix the code, tests, or PR evidence instead.

## 5. Host-Side Governance Maintenance

These scripts are executed exclusively from the repository owner's authenticated host machine (`gh auth login`) and never read or store raw tokens in the repository:

- Apply or update `main` branch ruleset: `./ci/protect-main.sh`
- Create or update this pinned standing guide issue: `./ci/install-standing-guide.sh`
