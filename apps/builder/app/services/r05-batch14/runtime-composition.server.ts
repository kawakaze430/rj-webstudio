import { prisma } from "@webstudio-is/prisma-client";
import env from "~/env/env.server";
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
  PrismaR05Batch14Repository,
  type PrismaBatch14Client,
} from "./prisma-repositories.server";

export interface Batch14RuntimeDeps {
  readonly authDeps: AuthGuardDependencies;
  readonly repository: PrismaR05Batch14Repository;
  readonly circuitBreaker: TenantCircuitBreaker;
  readonly rateLimiter: TenantRateLimiter;
  readonly signingSecret: string;
}

const defaultSessionReader: SessionReader = {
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

export const createBatch14RuntimeDeps = (params: {
  readonly authDb: PrismaAuthLookupClient;
  readonly batch14Db: PrismaBatch14Client;
  readonly sessionReader?: SessionReader;
  readonly signingSecret: string;
  readonly rateLimitCapacity?: number;
}): Batch14RuntimeDeps => {
  const secret = params.signingSecret.trim();
  if (secret.length < 16) {
    throw new Error(
      "R05_BATCH14_CONFIG_ERROR: signingSecret must be at least 16 characters."
    );
  }
  return {
    authDeps: createPrismaAuthGuardDeps({
      db: params.authDb,
      sessionReader: params.sessionReader ?? defaultSessionReader,
      signingSecret: secret,
    }),
    repository: new PrismaR05Batch14Repository(params.batch14Db),
    circuitBreaker: new TenantCircuitBreaker(5, 30_000),
    rateLimiter: new TenantRateLimiter(params.rateLimitCapacity ?? 60, 1),
    signingSecret: secret,
  };
};

let cachedProductionDeps: Batch14RuntimeDeps | null = null;

export const getBatch14RuntimeDeps = (): Batch14RuntimeDeps => {
  if (cachedProductionDeps) {
    return cachedProductionDeps;
  }
  const secret = env.AUTH_SECRET?.trim() ?? "";
  if (secret.length < 16) {
    throw new Error(
      "R05_BATCH14_CONFIG_ERROR: env.AUTH_SECRET must be configured (>= 16 chars) for Batch 14."
    );
  }
  cachedProductionDeps = createBatch14RuntimeDeps({
    authDb: prisma as unknown as PrismaAuthLookupClient,
    batch14Db: prisma as unknown as PrismaBatch14Client,
    sessionReader: defaultSessionReader,
    signingSecret: secret,
  });
  return cachedProductionDeps;
};
