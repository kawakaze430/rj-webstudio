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
  TenantCircuitBreaker,
  TenantRateLimiter,
} from "../r05-batch1/resilience-and-crypto.server";
import {
  PrismaR05Batch2Repository,
  type PrismaBatch2Client,
} from "./prisma-repositories.server";

export interface Batch2RuntimeDeps {
  readonly auth: AuthGuardDependencies;
  readonly repository: PrismaR05Batch2Repository;
  readonly circuitBreaker: TenantCircuitBreaker;
  readonly rateLimiter: TenantRateLimiter;
  readonly encryptionSecret: string;
}

export const createBatch2RuntimeDeps = (params: {
  readonly authDb: PrismaAuthLookupClient;
  readonly batch2Db: PrismaBatch2Client;
  readonly sessionReader: SessionReader;
  readonly signingSecret: string;
  readonly encryptionSecret?: string;
  readonly rateLimitCapacity?: number;
  readonly rateLimitRefillPerSec?: number;
}): Batch2RuntimeDeps => ({
  auth: createPrismaAuthGuardDeps({
    db: params.authDb,
    sessionReader: params.sessionReader,
    signingSecret: params.signingSecret,
  }),
  repository: new PrismaR05Batch2Repository(params.batch2Db),
  circuitBreaker: new TenantCircuitBreaker(5, 30_000),
  rateLimiter: new TenantRateLimiter(
    params.rateLimitCapacity ?? 60,
    params.rateLimitRefillPerSec ?? 10
  ),
  encryptionSecret: params.encryptionSecret ?? params.signingSecret,
});

let cachedBatch2Deps: Batch2RuntimeDeps | null = null;

export const getBatch2RuntimeDeps = (): Batch2RuntimeDeps => {
  if (cachedBatch2Deps) {
    return cachedBatch2Deps;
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
  cachedBatch2Deps = createBatch2RuntimeDeps({
    authDb: prisma as unknown as PrismaAuthLookupClient,
    batch2Db: prisma as unknown as PrismaBatch2Client,
    sessionReader,
    signingSecret,
    encryptionSecret: signingSecret,
  });
  return cachedBatch2Deps;
};
