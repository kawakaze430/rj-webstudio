import { batchRuntime } from "../r05-request.server";
import { PrismaR05Batch7Repository } from "./prisma-repositories.server";

export const getBatch7RuntimeDeps = () => {
  const scope = batchRuntime(7);
  return {
    authDeps: scope.auth,
    get repository() {
      return new PrismaR05Batch7Repository(scope.db);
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

export type Batch7RuntimeDeps = ReturnType<typeof getBatch7RuntimeDeps>;
