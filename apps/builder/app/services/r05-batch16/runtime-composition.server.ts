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
  PrismaR05Batch16Repository,
  type PrismaBatch16Client,
} from "./prisma-repositories.server";

export interface Batch16RuntimeDeps {
  readonly authDeps: AuthGuardDependencies;
  readonly repository: PrismaR05Batch16Repository;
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

export const createBatch16RuntimeDeps = (params: {
  readonly authDb: PrismaAuthLookupClient;
  readonly batch16Db: PrismaBatch16Client;
  readonly sessionReader?: SessionReader;
  readonly signingSecret: string;
  readonly rateLimitCapacity?: number;
}): Batch16RuntimeDeps => {
  const secret = params.signingSecret.trim();
  if (secret.length < 16) {
    throw new Error(
      "R05_BATCH16_CONFIG_ERROR: signingSecret must be at least 16 characters."
    );
  }
  return {
    authDeps: createPrismaAuthGuardDeps({
      db: params.authDb,
      sessionReader: params.sessionReader ?? defaultSessionReader,
      signingSecret: secret,
    }),
    repository: new PrismaR05Batch16Repository(params.batch16Db),
    circuitBreaker: new TenantCircuitBreaker(5, 30_000),
    rateLimiter: new TenantRateLimiter(params.rateLimitCapacity ?? 60, 1),
    signingSecret: secret,
  };
};

let cachedProductionDeps: Batch16RuntimeDeps | null = null;

export const getBatch16RuntimeDeps = (): Batch16RuntimeDeps => {
  if (cachedProductionDeps) {
    return cachedProductionDeps;
  }
  const secret = env.AUTH_SECRET?.trim() ?? "";
  if (secret.length < 16) {
    throw new Error(
      "R05_BATCH16_CONFIG_ERROR: env.AUTH_SECRET must be configured (>= 16 chars) for Batch 16."
    );
  }
  cachedProductionDeps = createBatch16RuntimeDeps({
    authDb: prisma as unknown as PrismaAuthLookupClient,
    batch16Db: prisma as unknown as PrismaBatch16Client,
    sessionReader: defaultSessionReader,
    signingSecret: secret,
  });
  return cachedProductionDeps;
};
