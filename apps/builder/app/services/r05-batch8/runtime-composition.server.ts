import { batchRuntime } from "../r05-request.server";
import { PrismaR05Batch8Repository } from "./prisma-repositories.server";

export const getBatch8RuntimeDeps = () => {
  const scope = batchRuntime(8);
  return {
    authDeps: scope.auth,
    get repository() {
      return new PrismaR05Batch8Repository(scope.db);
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

export type Batch8RuntimeDeps = ReturnType<typeof getBatch8RuntimeDeps>;
