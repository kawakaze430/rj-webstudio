import { batchRuntime } from "../r05-request.server";
import { PrismaR05Batch14Repository } from "./prisma-repositories.server";

export const getBatch14RuntimeDeps = () => {
  const scope = batchRuntime(14);
  return {
    authDeps: scope.auth,
    get repository() {
      return new PrismaR05Batch14Repository(scope.db);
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

export type Batch14RuntimeDeps = ReturnType<typeof getBatch14RuntimeDeps>;
