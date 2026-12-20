import { batchRuntime } from "../r05-request.server";
import { PrismaR05Batch9Repository } from "./prisma-repositories.server";

export const getBatch9RuntimeDeps = () => {
  const scope = batchRuntime(9);
  return {
    authDeps: scope.auth,
    get repository() {
      return new PrismaR05Batch9Repository(scope.db);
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

export type Batch9RuntimeDeps = ReturnType<typeof getBatch9RuntimeDeps>;
