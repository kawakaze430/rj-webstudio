import { batchRuntime } from "../r05-request.server";
import { PrismaR05Batch10Repository } from "./prisma-repositories.server";

export const getBatch10RuntimeDeps = () => {
  const scope = batchRuntime(10);
  return {
    authDeps: scope.auth,
    get repository() {
      return new PrismaR05Batch10Repository(scope.db);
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

export type Batch10RuntimeDeps = ReturnType<typeof getBatch10RuntimeDeps>;
