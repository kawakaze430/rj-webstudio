import { batchRuntime } from "../r05-request.server";
import { PrismaR05Batch5Repository } from "./prisma-repositories.server";

export const getBatch5RuntimeDeps = () => {
  const scope = batchRuntime(5);
  return {
    auth: scope.auth,
    get repository() {
      return new PrismaR05Batch5Repository(scope.db);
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

export type Batch5RuntimeDeps = ReturnType<typeof getBatch5RuntimeDeps>;
