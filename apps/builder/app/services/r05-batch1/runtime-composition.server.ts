import { prisma } from "@webstudio-is/prisma-client";
import env from "../../env/env.server";
import { sessionStorage } from "../session.server";
import {
  createPrismaAuthGuardDeps,
  type PrismaAuthLookupClient,
  type SessionReader,
} from "../r05-auth-composition.server";
import type { AuthGuardDependencies } from "../r05-auth-guard.server";
import {
  PrismaR05Batch1Repository,
  type PrismaBatch1Client,
} from "./prisma-repositories.server";
import {
  TenantCircuitBreaker,
  TenantRateLimiter,
} from "./resilience-and-crypto.server";

export interface Batch1RuntimeDeps {
  readonly auth: AuthGuardDependencies;
  readonly repository: PrismaR05Batch1Repository;
  readonly circuitBreaker: TenantCircuitBreaker;
  readonly rateLimiter: TenantRateLimiter;
  readonly encryptionSecret: string;
}

/**
 * Pure DI factory used by both live runtime composition and deterministic
 * integration/unit tests (zero hardcoded secrets; fails closed when secret is
 * empty or < 16 chars).
 */
export const createBatch1RuntimeDeps = (params: {
  readonly authDb: PrismaAuthLookupClient;
  readonly batch1Db: PrismaBatch1Client;
  readonly sessionReader: SessionReader;
  readonly signingSecret: string;
  readonly encryptionSecret?: string;
  readonly rateLimitCapacity?: number;
  readonly rateLimitRefillPerSec?: number;
}): Batch1RuntimeDeps => ({
  auth: createPrismaAuthGuardDeps({
    db: params.authDb,
    sessionReader: params.sessionReader,
    signingSecret: params.signingSecret,
  }),
  repository: new PrismaR05Batch1Repository(params.batch1Db),
  circuitBreaker: new TenantCircuitBreaker(5, 30_000),
  rateLimiter: new TenantRateLimiter(
    params.rateLimitCapacity ?? 60,
    params.rateLimitRefillPerSec ?? 10
  ),
  encryptionSecret: params.encryptionSecret ?? params.signingSecret,
});

let cachedRuntimeDeps: Batch1RuntimeDeps | null = null;

/**
 * Live production composition root wired directly to Prisma ORM (`prisma`),
 * Remix `sessionStorage`, and validated `env.AUTH_SECRET` (fail-closed: never
 * falls back to any hardcoded literal secret).
 */
export const getBatch1RuntimeDeps = (): Batch1RuntimeDeps => {
  if (cachedRuntimeDeps) {
    return cachedRuntimeDeps;
  }
  const signingSecret = env.AUTH_SECRET ?? "";
  const sessionReader: SessionReader = {
    getUserIdFromCookie: async (cookieHeader: string) => {
      try {
        const session = await sessionStorage.getSession(cookieHeader);
        const user = session.get("user") as { id?: unknown } | undefined;
        if (user && typeof user.id === "string" && user.id.length > 0) {
          return user.id;
        }
        const directUserId = session.get("userId");
        return typeof directUserId === "string" && directUserId.length > 0
          ? directUserId
          : null;
      } catch {
        return null;
      }
    },
  };
  cachedRuntimeDeps = createBatch1RuntimeDeps({
    authDb: prisma as unknown as PrismaAuthLookupClient,
    batch1Db: prisma as unknown as PrismaBatch1Client,
    sessionReader,
    signingSecret,
    encryptionSecret: signingSecret,
  });
  return cachedRuntimeDeps;
};
