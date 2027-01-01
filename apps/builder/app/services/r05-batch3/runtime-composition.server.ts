import { batchRuntime } from "../r05-request.server";
import { PrismaR05Batch3Repository } from "./prisma-repositories.server";

export const getBatch3RuntimeDeps = () => {
  const scope = batchRuntime(3);
  return {
    auth: scope.auth,
    get repository() {
      return new PrismaR05Batch3Repository(scope.db);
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

export type Batch3RuntimeDeps = ReturnType<typeof getBatch3RuntimeDeps>;
