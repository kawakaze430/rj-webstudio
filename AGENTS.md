# AGENTS.md — Standing Rules for AI Agents & Contributors

These standing rules are mandatory for all AI agents (orchestrators and sub-agents) and human contributors working on `kawakaze430/rj-webstudio`.

## 1. Exact 100% 4-Layer Production Rule

Every feature implementation MUST be 100% production-complete across all four layers before a PR can leave Draft status:

1. **Layer 1 — Prisma / SQL / Repositories:** Persist all runtime data in PostgreSQL using Prisma schema models (`@webstudio-is/prisma-client`), SQL migrations, indexes, tenant scoping, and dedicated repository modules.
2. **Layer 2 — Domain / Real Crypto / Resilience:** Implement business logic in typed domain services using real Node.js `crypto` primitives (HMAC-SHA256, AES-256-GCM, `timingSafeEqual`, etc.) and proper error handling, timeouts, and idempotency.
3. **Layer 3 — Real Server Auth / Zod REST Routes + Roadmap Slug Aliases:** Protect every route with `apps/builder/app/services/r05-auth-guard.server.ts` (fail-closed), validate all inputs with strict Zod schemas, and expose both canonical REST routes and roadmap slug aliases.
4. **Layer 4 — Mounted Interactive Remix UI + Positive/Negative Regression Tests:** Ship a mounted, interactive Remix CRUD workspace UI page alongside full positive and negative automated regression tests.

## 2. Zero Forbidden Shortcuts

The following shortcuts are strictly prohibited and will fail review and CI (`scripts/ci/verify-pr-evidence.mjs`):

- **NO volatile in-memory runtime stores** (`Map`, `Set`, or module-level arrays holding persistent business records instead of Prisma/PostgreSQL).
- **NO spoofable identity or privilege headers** (`x-tenant-id`, `x-actor-id`, `x-actor-roles`, `x-actor-permissions`) trusted for auth or tenant scoping.
- **NO fake/stubbed cryptography, auth bypasses, or hardcoded fallback credentials.**
- **NO skipped or focused tests** (`test.skip`, `it.skip`, `describe.skip`, `it.todo`, `test.only`, `describe.only`).
- **NO shared `.oxlintrc.json` edits** in feature PRs to silence lint warnings; fix the code so `oxlint --deny-warnings` passes cleanly.
- **NO API-only deliveries** for user-facing features without a mounted interactive Remix UI route.

## 3. Zero Shell Commands in Sub-Agents

- **Sub-agents MUST execute strictly zero shell commands.** Sub-agents are restricted to file inspection and editing tools (`view_file`, `write_to_file`, and equivalent code-editing tools).
- Only the top-level orchestrator or human contributor runs shell commands (`pnpm`, `tsc`, `vitest`, `git`, `node scripts/ci/verify-pr-evidence.mjs`, `gh`).

## 4. Master Tracker Safety Rule

- **ALWAYS** link feature commits and PRs to master trackers using `Part of #1` or `Part of #2`.
- **NEVER** write `Closes #1`, `Closes #2`, `Fixes #1`, `Fixes #2`, `Resolves #1`, or `Resolves #2`. Master tracking issues must never be auto-closed by feature PR merges.

## 5. Mandatory Negative-Case Testing

Every PR MUST include automated negative-case regression tests proving fail-closed behavior, including:

- Unauthenticated requests rejected (`401`).
- Spoofed `x-tenant-id`, `x-actor-id`, `x-actor-roles`, or `x-actor-permissions` headers rejected (`401`/`403`).
- Cross-tenant resource access or insufficient role/permission rejected (`403`/`404`).
- Invalid or malformed Zod request payloads rejected (`400`/`422`).
- Before-fix / negative-case proof documented in the PR description.

## 6. Required Verification Gate Commands

Before pushing or marking any PR Ready for Review, run and record the exact output of all baseline commands (see `docs/engineering/verification.md`):

```bash
pnpm --filter @webstudio-is/prisma-client exec prisma validate
pnpm exec oxfmt --check
pnpm exec oxlint --deny-warnings
tsc --noEmit
vitest run --reporter=json --outputFile=test-report.json
node scripts/ci/verify-pr-evidence.mjs --test-report test-report.json --diff pr.diff
```

## 7. Governance References

- Verification baseline & checklist: `docs/engineering/verification.md`
- Incident & root-cause catalog: `docs/engineering/incidents.md`
- CI, auth & ownership controls: `docs/engineering/controls.md`
- Contributor workflow: `CONTRIBUTING.md`
