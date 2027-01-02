# Engineering Controls Inventory

This document catalogs all in-repository CI, policy, authentication, and ownership controls alongside host-side activation scripts that enforce the Phase 0 engineering standards for `kawakaze430/rj-webstudio`.

## 1. In-Repository Controls

| Control Path | Category | Purpose & Enforcement Scope | Failure Mode | Owner |
| --- | --- | --- | --- | --- |
| `scripts/ci/verify-pr-evidence.mjs` | CI Policy & Diff Gate | Parses `vitest run --reporter=json` output (`--test-report`) and PR git diff (`--diff`). Verifies zero test failures, zero skipped/todo tests, absence of forbidden shortcuts (in-memory runtime stores, spoofable identity/role headers, unapproved lint suppressions), and presence of required verification evidence. | Fail-closed (non-zero exit blocks merge) | `@kawakaze430` |
| `.github/workflows/rj-webstudio-verification-gate.yml` | GitHub Actions Workflow | Runs the full baseline verification pipeline on every pull request and push to protected branches: `prisma validate`, `oxfmt --check`, `oxlint --deny-warnings`, `tsc --noEmit`, `vitest run --reporter=json`, and `node scripts/ci/verify-pr-evidence.mjs`. | Fail-closed (required status check on `main`) | `@kawakaze430` |
| `apps/builder/app/services/r05-auth-guard.server.ts` | Server Auth Guard | Single authoritative server-side authentication and authorization guard for R05 routes. Extracts verified caller credentials, resolves tenant/actor context securely, enforces RBAC/permissions, and rejects spoofed raw headers (`x-tenant-id`, `x-actor-id`, `x-actor-roles`, `x-actor-permissions`). | Fail-closed (`401`/`403` on missing or invalid credentials) | `@kawakaze430` |
| `CODEOWNERS` | Ownership & Review Gate | Requires explicit approval from `@kawakaze430` for any modification to `.github/workflows/`, `scripts/ci/`, `ci/`, `docs/engineering/`, `apps/builder/app/services/r05-auth-guard.server.ts`, `AGENTS.md`, and `CONTRIBUTING.md`. | Blocks merge without code owner approval when branch protection is active | `@kawakaze430` |
| `.github/pull_request_template.md` | Governance & Review Template | Standardizes PR submissions with an Acceptance Evidence table, Before-Fix / Negative-Case Proof section, Exact Verification Commands & Results log, and an 8-item production & tracker-safety checklist. | Review rejection / evidence gate failure if incomplete | `@kawakaze430` |

## 2. Host-Side Activation Scripts

Host-side scripts live under `ci/` and are executed by repository administrators or orchestration hosts to bind in-repo controls to GitHub branch protection and local agent environments.

| Script Path | Purpose | When to Run | Owner |
| --- | --- | --- | --- |
| `ci/protect-main.sh` | Configures GitHub branch protection rules on `main` via the GitHub API / `gh` CLI: requires the `rj-webstudio-verification-gate` status check to pass, enforces `CODEOWNERS` review, disables force pushes and branch deletions, and requires linear/up-to-date verification before merge. | Run once during Phase 0 bootstrap and re-run whenever required CI check names or branch protection policies change. | `@kawakaze430` |
| `ci/install-standing-guide.sh` | Installs and synchronizes the standing engineering governance guide (`AGENTS.md` and associated verification rules) into the host/orchestrator workspace so AI agents and local contributor environments load the authoritative rules automatically. | Run during workstation or orchestrator setup and after updates to `AGENTS.md` or `docs/engineering/`. | `@kawakaze430` |

## 3. Control Maintenance & Change Governance

- **No Silent Bypass:** Weakening any rule in `scripts/ci/verify-pr-evidence.mjs`, `.github/workflows/rj-webstudio-verification-gate.yml`, or `apps/builder/app/services/r05-auth-guard.server.ts` requires an explicit, reviewed PR approved by `@kawakaze430` via `CODEOWNERS`.
- **Incident Traceability:** Every new systemic defect must be logged in `docs/engineering/incidents.md` with a corresponding prevention control mapped back to this inventory.
