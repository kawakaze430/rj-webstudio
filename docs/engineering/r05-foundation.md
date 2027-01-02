# R05 foundation deployment and recovery

[PR #43](https://github.com/kawakaze430/rj-webstudio/pull/43) provides the shared API dispatcher, database state, request controls and dashboard. Each feature PR supplies its domain service and route. Use the [feature map](https://github.com/kawakaze430/rj-webstudio/issues/44) to find the owner of a missing module and the [release plan](https://github.com/kawakaze430/rj-webstudio/issues/85) to check integration dependencies.

## Prepare a release

1. Use Node 22 with type stripping and module hooks available, pnpm 9.14.4 and PostgreSQL 16. Run `pnpm install --frozen-lockfile` at the repository root.
2. Inject the existing Builder `AUTH_SECRET` and distinct `R05_SIGNING_SECRET` and `R05_ENCRYPTION_SECRET` values into the server from the deployment secret store. Generate each from at least 32 random bytes and keep them consistent across replicas. Never put them in browser configuration. Preserve the old encryption key until encrypted records have been migrated and a restore drill succeeds. Rotating the signing key invalidates outstanding signed grants.
3. Configure `DATABASE_URL` for application traffic and `DIRECT_URL` for schema changes on the same database. Check connection capacity for interactive transactions. Keep the proxy's public scheme and host accurate so browser writes pass the exact Origin check.
4. Validate the schema and regenerate the client before building. Build the same revision that supplied the migration files.

```sh
pnpm --filter @webstudio-is/prisma-client exec prisma validate
pnpm --filter @webstudio-is/prisma-client generate
pnpm build
```

## Apply the database changes

Take a restorable snapshot and rehearse the upgrade on a copy. Stop concurrent R05 writers. Check the existing application migration history first. Use the repository's migration command from the root with the deployment environment already loaded.

```sh
pnpm --filter @webstudio-is/prisma-client migrations status
pnpm --filter @webstudio-is/prisma-client migrations migrate
pnpm --filter @webstudio-is/prisma-client migrations status
```

Apply the 16 time-ordered batch migrations under `packages/prisma-client/prisma/migrations` followed by `20261221000000_r05_request_state`. The final migration adds a sequence to each ledger and creates the tenant/batch bucket, key and replay tables. Allow for table locks on existing ledgers. Keep Prisma's schema push confined to disposable CI databases.

For an upgrade from a preview with populated ledgers, export the last proven checksum of every chain before applying the final migration. Batches 7–11 link entries across a tenant. Verify the scope in each repository for the other batches. PostgreSQL can assign identity values to existing rows in physical order. Compare the ordered checksum links and final tip to the export before reopening writes. If any chain diverges, retain the snapshot, stop rollout and repair ordering from the verified links in staging first. Existing records created before request-state tracking have no replay receipts. Drain pending retries before switching versions.

## Authorize a client

- Use the signed Builder session and a single `workspaceId`. The dashboard requires an active owner, administrator, editor or builder. A viewer can use eligible read endpoints. Mutations require at least editor access and deletion requires admin access. More restrictive domain rules still apply.
- For programmatic clients, provision a separate high-entropy opaque key through a trusted server operation. Store only its lowercase SHA-256 hex digest as `R05ApiKey.keyHash` with the actual actor, workspace, least-privilege role and expiry. Deliver the secret once through a secure channel. Set `revokedAt` to withdraw it. A project share token cannot authorize workspace access.
- Bind every signed bearer to the actor, workspace, roles and an expiry in Unix seconds. Current membership must still authorize the operation. Test revocation using the same credential on a second replica.
- Keep upstream endpoints in server configuration. Require HTTPS and disable redirects. Missing endpoints are reported as degraded. Complete provider-specific authorization, egress controls and delivery verification on each feature branch before enabling external actions.

## Integrate a feature

Keep the feature number and the two public paths in `apps/builder/app/r05-endpoints.ts` stable. Use the matching primary `api.v2.*.ts` route with loader and action exports. Remix sends both URLs through `api.v2.$.tsx` and the dispatcher resolves the primary module from the build manifest. Rebuild after installing a feature. An uninstalled module returns 404 and its workspace controls are unavailable.

Send JSON objects up to 1 MiB. Use the existing upload path for binary assets. Send a new `Idempotency-Key` for each POST, and reuse it only for the same operation. A successful replay by the same actor returns a 200 acknowledgment with `idempotentReplay`. Read the current state again for the document. A changed method, query, payload or actor under the same workspace, feature and key returns 409. The two URL aliases share a replay namespace. Refresh on optimistic conflicts and do not blindly resubmit stale edits.

The transaction serializes on one workspace and batch. Buckets hold 60 units and refill by 10 per second in batches 1–6 and one per second in batches 7–16. Respect 429 responses and back off. Five recorded failures inside 30 seconds open the circuit. Rejected handler responses roll back state and ledger writes while retaining rate and circuit updates. A thrown exception aborts the transaction. External delivery cannot be rolled back by PostgreSQL. Queue irreversible provider work after commit with a durable outbox and a provider idempotency key. Track that work in #85.

## Verify and recover

Run the native checks, the PostgreSQL workflow, the full workspace tests and the browser scenario on the release revision. The PostgreSQL test requires an isolated local database named `r05_ci`. Use the verification workflow to initialize it and replay the migrations twice.

```sh
node --experimental-strip-types --test scripts/ci/r05-foundation.test.mjs
pnpm exec tsx --conditions=webstudio apps/builder/scripts/r05-postgres.integration.ts
pnpm -r test
pnpm --filter @webstudio-is/builder e2e r05-workspace
```

Canary with two workspaces. Check the sidebar, a bookmarked batch, both URL aliases, authorized CRUD, tenant denial, duplicate POST, stale version, revoked key and soft deletion. Monitor 401, 403, 409, 429 and 503 rates, transaction timeouts and database lock waits. Preserve request identifiers and exclude credentials and payloads from diagnostics.

If checks fail, stop new R05 writes and drain requests. Restore the last compatible application revision with the additive tables intact. Retain replay receipts, audit rows and keys. Check for external deliveries before retrying. If a data restore is necessary, recover to an isolated database first and reconcile writes after the snapshot before switching connections. Resume only after the canary and audit-chain verification pass.
