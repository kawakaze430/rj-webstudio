import { batchRuntime } from "../r05-request.server";
import { PrismaR05Batch2Repository } from "./prisma-repositories.server";

export const getBatch2RuntimeDeps = () => {
  const scope = batchRuntime(2);
  return {
    auth: scope.auth,
    get repository() {
      return new PrismaR05Batch2Repository(scope.db);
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

export type Batch2RuntimeDeps = ReturnType<typeof getBatch2RuntimeDeps>;
