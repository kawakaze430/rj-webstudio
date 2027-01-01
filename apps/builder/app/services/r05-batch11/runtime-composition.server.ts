import { batchRuntime } from "../r05-request.server";
import { PrismaR05Batch11Repository } from "./prisma-repositories.server";

export const getBatch11RuntimeDeps = () => {
  const scope = batchRuntime(11);
  return {
    authDeps: scope.auth,
    get repository() {
      return new PrismaR05Batch11Repository(scope.db);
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

export type Batch11RuntimeDeps = ReturnType<typeof getBatch11RuntimeDeps>;
