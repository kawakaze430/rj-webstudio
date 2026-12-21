import type { ActionFunctionArgs, LoaderFunctionArgs } from "@remix-run/node";
import { prisma } from "@webstudio-is/prisma-client";
import env from "~/env/env.server";
import { authenticateR05Request } from "./r05-auth-guard.server";
import { createPrismaAuthGuardDeps } from "./r05-auth-composition.server";
import { resolveR05Session } from "./r05-dashboard.server";
import { resources } from "./r05-modules.server";
import {
  mutationIdentity,
  requestFailure,
  runR05Operation,
} from "./r05-request.server";

export const dispatchR05 = async (
  args: LoaderFunctionArgs | ActionFunctionArgs
) => {
  const { request } = args;
  const { pathname } = new URL(request.url);
  const resource = resources.find(
    (item) => item.endpoint === pathname || item.roadmapAlias === pathname
  );
  if (!resource?.load) {
    return requestFailure(404, "FEATURE_UNAVAILABLE");
  }
  const signingSecret = env.R05_SIGNING_SECRET?.trim();
  const encryptionSecret = env.R05_ENCRYPTION_SECRET?.trim();
  if (
    !signingSecret ||
    !encryptionSecret ||
    signingSecret.length < 32 ||
    encryptionSecret.length < 32 ||
    signingSecret === encryptionSecret ||
    [signingSecret, encryptionSecret].includes(env.AUTH_SECRET?.trim() ?? "")
  ) {
    return requestFailure(503, "R05_CONFIGURATION_REQUIRED");
  }
  const read = ["GET", "HEAD"].includes(request.method);
  const requiredRole = read
    ? "viewer"
    : request.method === "DELETE"
      ? "admin"
      : "editor";
  try {
    // Resolve the signed Remix session outside the row lock. Membership
    // and revoked credentials are checked again inside the transaction.
    const session =
      request.headers.has("cookie") &&
      !request.headers.has("authorization") &&
      !request.headers.has("x-api-key") &&
      !request.headers.has("x-auth-token") &&
      (env.AUTH_SECRET?.trim().length ?? 0) >= 16
        ? await resolveR05Session(request)
        : null;
    const options = {
      signingSecret,
      resolveSessionCookie: async () => session,
    };
    // Reject unauthorized uploads before decoding JSON. Never hold a database
    // connection while awaiting the request stream.
    if (!read) {
      const access = await authenticateR05Request(
        request,
        createPrismaAuthGuardDeps({ ...options, db: prisma }),
        { requiredRole }
      );
      if (!access.ok) {
        return access.response;
      }
    }
    const identity = await mutationIdentity(request);
    if (identity instanceof Response) {
      return identity;
    }
    const handler = await resource.load();
    return await prisma.$transaction(
      async (db) => {
        const auth = createPrismaAuthGuardDeps({ ...options, db });
        const result = await authenticateR05Request(request, auth, {
          requiredRole,
        });
        if (!result.ok) {
          return result.response;
        }
        return runR05Operation({
          db,
          batch: resource.batch,
          featureId: resource.id,
          principal: result.principal,
          auth,
          identity,
          encryptionSecret,
          run: () => (read ? handler.loader(args) : handler.action(args)),
        });
      },
      { maxWait: 2000, timeout: 10_000 }
    );
  } catch (error) {
    if (error instanceof Response) {
      return error;
    }
    const code =
      error && typeof error === "object" && "code" in error ? error.code : null;
    if (code === "P2002" || code === "P2034") {
      return requestFailure(409, "WRITE_CONFLICT");
    }
    console.error("R05 operation failed", { feature: resource.id, code });
    return requestFailure(503, "R05_UNAVAILABLE");
  }
};
