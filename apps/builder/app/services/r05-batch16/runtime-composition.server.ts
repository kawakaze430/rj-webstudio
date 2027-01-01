import { batchRuntime } from "../r05-request.server";
import { PrismaR05Batch16Repository } from "./prisma-repositories.server";

export const getBatch16RuntimeDeps = () => {
  const scope = batchRuntime(16);
  return {
    authDeps: scope.auth,
    get repository() {
      return new PrismaR05Batch16Repository(scope.db);
    },
    get circuitBreaker() {
      return scope.circuitBreaker;
    },
    get rateLimiter() {
      return scope.rateLimiter;
    },
    get signingSecret() {
      return scope.signingSecret;
    },
  };
};

export type Batch16RuntimeDeps = ReturnType<typeof getBatch16RuntimeDeps>;
