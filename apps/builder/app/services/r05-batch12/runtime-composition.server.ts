import { batchRuntime } from "../r05-request.server";
import { PrismaR05Batch12Repository } from "./prisma-repositories.server";

export const getBatch12RuntimeDeps = () => {
  const scope = batchRuntime(12);
  return {
    authDeps: scope.auth,
    get repository() {
      return new PrismaR05Batch12Repository(scope.db);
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

export type Batch12RuntimeDeps = ReturnType<typeof getBatch12RuntimeDeps>;
