import { batchRuntime } from "../r05-request.server";
import { PrismaR05Batch13Repository } from "./prisma-repositories.server";

export const getBatch13RuntimeDeps = () => {
  const scope = batchRuntime(13);
  return {
    authDeps: scope.auth,
    get repository() {
      return new PrismaR05Batch13Repository(scope.db);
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

export type Batch13RuntimeDeps = ReturnType<typeof getBatch13RuntimeDeps>;
