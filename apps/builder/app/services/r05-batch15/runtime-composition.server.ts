import { batchRuntime } from "../r05-request.server";
import { PrismaR05Batch15Repository } from "./prisma-repositories.server";

export const getBatch15RuntimeDeps = () => {
  const scope = batchRuntime(15);
  return {
    authDeps: scope.auth,
    get repository() {
      return new PrismaR05Batch15Repository(scope.db);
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

export type Batch15RuntimeDeps = ReturnType<typeof getBatch15RuntimeDeps>;
