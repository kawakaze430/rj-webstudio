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
  PrismaR05Batch6Repository,
  type PrismaBatch6Client,
} from "./prisma-repositories.server";

export interface Batch6RuntimeDeps {
  readonly auth: AuthGuardDependencies;
  readonly repository: PrismaR05Batch6Repository;
  readonly circuitBreaker: TenantCircuitBreaker;
  readonly rateLimiter: TenantRateLimiter;
  readonly encryptionSecret: string;
}

export const createBatch6RuntimeDeps = (params: {
  readonly authDb: PrismaAuthLookupClient;
  readonly batch6Db: PrismaBatch6Client;
  readonly sessionReader: SessionReader;
  readonly signingSecret: string;
  readonly encryptionSecret?: string;
  readonly rateLimitCapacity?: number;
  readonly rateLimitRefillPerSec?: number;
}): Batch6RuntimeDeps => ({
  auth: createPrismaAuthGuardDeps({
    db: params.authDb,
    sessionReader: params.sessionReader,
    signingSecret: params.signingSecret,
  }),
  repository: new PrismaR05Batch6Repository(params.batch6Db),
  circuitBreaker: new TenantCircuitBreaker(5, 30_000),
  rateLimiter: new TenantRateLimiter(
    params.rateLimitCapacity ?? 60,
    params.rateLimitRefillPerSec ?? 10
  ),
  encryptionSecret: params.encryptionSecret ?? params.signingSecret,
});

let cachedBatch6Deps: Batch6RuntimeDeps | null = null;

export const getBatch6RuntimeDeps = (): Batch6RuntimeDeps => {
  if (cachedBatch6Deps) {
    return cachedBatch6Deps;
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
  cachedBatch6Deps = createBatch6RuntimeDeps({
    authDb: prisma as unknown as PrismaAuthLookupClient,
    batch6Db: prisma as unknown as PrismaBatch6Client,
    sessionReader,
    signingSecret,
    encryptionSecret: signingSecret,
  });
  return cachedBatch6Deps;
};
