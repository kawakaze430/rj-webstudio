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
  PrismaR05Batch5Repository,
  type PrismaBatch5Client,
} from "./prisma-repositories.server";

export interface Batch5RuntimeDeps {
  readonly auth: AuthGuardDependencies;
  readonly repository: PrismaR05Batch5Repository;
  readonly circuitBreaker: TenantCircuitBreaker;
  readonly rateLimiter: TenantRateLimiter;
  readonly encryptionSecret: string;
}

export const createBatch5RuntimeDeps = (params: {
  readonly authDb: PrismaAuthLookupClient;
  readonly batch5Db: PrismaBatch5Client;
  readonly sessionReader: SessionReader;
  readonly signingSecret: string;
  readonly encryptionSecret?: string;
  readonly rateLimitCapacity?: number;
  readonly rateLimitRefillPerSec?: number;
}): Batch5RuntimeDeps => ({
  auth: createPrismaAuthGuardDeps({
    db: params.authDb,
    sessionReader: params.sessionReader,
    signingSecret: params.signingSecret,
  }),
  repository: new PrismaR05Batch5Repository(params.batch5Db),
  circuitBreaker: new TenantCircuitBreaker(5, 30_000),
  rateLimiter: new TenantRateLimiter(
    params.rateLimitCapacity ?? 60,
    params.rateLimitRefillPerSec ?? 10
  ),
  encryptionSecret: params.encryptionSecret ?? params.signingSecret,
});

let cachedBatch5Deps: Batch5RuntimeDeps | null = null;

export const getBatch5RuntimeDeps = (): Batch5RuntimeDeps => {
  if (cachedBatch5Deps) {
    return cachedBatch5Deps;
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
  cachedBatch5Deps = createBatch5RuntimeDeps({
    authDb: prisma as unknown as PrismaAuthLookupClient,
    batch5Db: prisma as unknown as PrismaBatch5Client,
    sessionReader,
    signingSecret,
    encryptionSecret: signingSecret,
  });
  return cachedBatch5Deps;
};
