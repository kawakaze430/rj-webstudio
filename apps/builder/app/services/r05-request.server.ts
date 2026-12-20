import { AsyncLocalStorage } from "node:async_hooks";
import type { Prisma } from "@webstudio-is/prisma-client";
import {
  buildNoStoreJsonResponse,
  type AuthGuardDependencies,
  type VerifiedPrincipal,
} from "./r05-auth-guard.server";
import {
  TenantCircuitBreaker,
  TenantRateLimiter,
  sha256Canonical,
} from "./r05-batch1/resilience-and-crypto.server";

type Scope = {
  batch: number;
  db: Prisma.TransactionClient;
  auth: AuthGuardDependencies;
  signingSecret: string;
  encryptionSecret: string;
  rateLimiter: TenantRateLimiter;
  circuitBreaker: TenantCircuitBreaker;
};

const requests = new AsyncLocalStorage<Scope>();

// Resource modules resolve their dependencies lazily. Calling one without the
// dispatcher cannot obtain a database handle or any credentials.
export const batchRuntime = (batch: number) => {
  const get = () => {
    const scope = requests.getStore();
    if (!scope || scope.batch !== batch) {
      throw new Error("R05 request scope mismatch.");
    }
    return scope;
  };
  const auth: AuthGuardDependencies = {
    get signingSecret() {
      return get().signingSecret;
    },
    lookupApiKeyByHash: (hash) => get().auth.lookupApiKeyByHash(hash),
    resolveSessionCookie: (cookie) => get().auth.resolveSessionCookie(cookie),
    currentRoles: async (actor, tenant) => {
      const { currentRoles } = get().auth;
      if (!currentRoles) {
        throw new Error("Missing membership lookup.");
      }
      return currentRoles(actor, tenant);
    },
  };
  return {
    auth,
    get db() {
      return get().db;
    },
    get circuitBreaker() {
      return get().circuitBreaker;
    },
    get rateLimiter() {
      return get().rateLimiter;
    },
    get signingSecret() {
      return get().signingSecret;
    },
    get encryptionSecret() {
      return get().encryptionSecret;
    },
  };
};

export const requestFailure = (status: number, code: string) =>
  buildNoStoreJsonResponse({ error: { code } }, status);

export const mutationIdentity = async (request: Request) => {
  if (request.method !== "POST") {
    return null;
  }
  const key = request.headers.get("idempotency-key")?.trim();
  if (!key || key.length > 200) {
    return requestFailure(400, "INVALID_IDEMPOTENCY_KEY");
  }
  if (request.headers.get("content-type")?.split(";")[0] !== "application/json") {
    return requestFailure(415, "JSON_REQUIRED");
  }
  try {
    const payload: unknown = await request.clone().json();
    if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
      return requestFailure(400, "INVALID_JSON_OBJECT");
    }
    return { key, requestHash: sha256Canonical(payload) };
  } catch {
    return requestFailure(400, "INVALID_JSON");
  }
};

type Operation = {
  db: Prisma.TransactionClient;
  principal: VerifiedPrincipal;
  auth: AuthGuardDependencies;
  encryptionSecret: string;
  featureId: string;
  batch: number;
  identity: { key: string; requestHash: string } | null;
  run: () => Promise<Response>;
};

const execute = async (input: Operation, scope: Scope) => {
  const { db, identity, featureId, principal, run } = input;
  const { tenantId, actorId } = principal;
  if (identity) {
    const previous = await db.r05IdempotencyRecord.findUnique({
      where: {
        tenantId_featureId_key: { tenantId, featureId, key: identity.key },
      },
    });
    if (previous) {
      if (
        previous.actorId !== actorId ||
        previous.requestHash !== identity.requestHash
      ) {
        return requestFailure(409, "IDEMPOTENCY_CONFLICT");
      }
      // Do not return a cached document after deletion or a permission change.
      return buildNoStoreJsonResponse({ featureId, idempotentReplay: true }, 200);
    }
  }

  await db.$executeRaw`SAVEPOINT r05_mutation`;
  const response = await requests.run(scope, run);
  if (!response.ok) {
    await db.$executeRaw`ROLLBACK TO SAVEPOINT r05_mutation`;
  } else if (identity) {
    await db.r05IdempotencyRecord.create({
      data: { tenantId, actorId, featureId, ...identity },
    });
  }
  await db.$executeRaw`RELEASE SAVEPOINT r05_mutation`;
  return response;
};

// Call only inside a Prisma interactive transaction. Concurrent replicas
// serialize on one tenant/batch row, including the first insert. Different
// tenants do not share a lock, a circuit, or a replay namespace.
export const runR05Operation = async (input: Operation) => {
  const { db, batch, principal, auth, encryptionSecret } = input;
  const { tenantId } = principal;
  await db.$executeRaw`
    INSERT INTO r05_rate_limit_bucket (tenant_id, batch, tokens, refill_at)
    VALUES (${tenantId}, ${batch}, 60, clock_timestamp())
    ON CONFLICT (tenant_id, batch) DO NOTHING
  `;
  const [row] = await db.$queryRaw<
    { tokens: number; refill_at: Date; failures: number[] }[]
  >`
    SELECT tokens, refill_at, failures FROM r05_rate_limit_bucket
    WHERE tenant_id = ${tenantId} AND batch = ${batch} FOR UPDATE
  `;
  const rateLimiter = new TenantRateLimiter(
    tenantId,
    row.tokens,
    row.refill_at,
    60,
    batch <= 6 ? 10 : 1
  );
  const circuitBreaker = new TenantCircuitBreaker(5, 30_000, row.failures);
  if (!rateLimiter.reserve(tenantId)) {
    return requestFailure(429, "RATE_LIMITED");
  }
  const result = await execute(input, {
    db,
    batch,
    auth,
    encryptionSecret,
    signingSecret: auth.signingSecret,
    rateLimiter,
    circuitBreaker,
  });
  await db.r05RateLimitBucket.update({
    where: { tenantId_batch: { tenantId, batch } },
    data: {
      ...rateLimiter.snapshot(),
      failures: circuitBreaker.snapshot(tenantId),
    },
  });
  return result;
};
