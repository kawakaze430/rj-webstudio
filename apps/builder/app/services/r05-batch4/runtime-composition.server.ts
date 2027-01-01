import { batchRuntime } from "../r05-request.server";
import { PrismaR05Batch4Repository } from "./prisma-repositories.server";

export const getBatch4RuntimeDeps = () => {
  const scope = batchRuntime(4);
  return {
    auth: scope.auth,
    get repository() {
      return new PrismaR05Batch4Repository(scope.db);
    },
    get circuitBreaker() {
      return scope.circuitBreaker;
    },
    get rateLimiter() {
      return scope.rateLimiter;
    },
    get encryptionSecret() {
      return scope.encryptionSecret;
    },
  };
};

export type Batch4RuntimeDeps = ReturnType<typeof getBatch4RuntimeDeps>;
