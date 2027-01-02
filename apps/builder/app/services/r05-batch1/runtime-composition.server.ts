import { batchRuntime } from "../r05-request.server";
import { PrismaR05Batch1Repository } from "./prisma-repositories.server";

export const getBatch1RuntimeDeps = () => {
  const scope = batchRuntime(1);
  return {
    auth: scope.auth,
    get repository() {
      return new PrismaR05Batch1Repository(scope.db);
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

export type Batch1RuntimeDeps = ReturnType<typeof getBatch1RuntimeDeps>;
