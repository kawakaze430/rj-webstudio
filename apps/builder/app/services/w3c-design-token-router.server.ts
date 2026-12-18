import { z } from "zod";
import { procedure, router } from "@webstudio-is/trpc-interface/index.server";
import type { AppContext } from "@webstudio-is/trpc-interface/index.server";
import {
  createDefaultW3cAdapter,
  createW3cTrpcProcedures,
} from "../../../../core/w3c/trpc-bridge";
import type { W3cTrpcProcedures } from "../../../../core/w3c/trpc-bridge";
import type { AuthContext } from "../../../../core/w3c/w3c_design_token_system_adapter";

let cachedProcedures: W3cTrpcProcedures | null = null;

const getProcedures = (): W3cTrpcProcedures => {
  if (!cachedProcedures) {
    cachedProcedures = createW3cTrpcProcedures(createDefaultW3cAdapter());
  }
  return cachedProcedures;
};

const buildAuthContextFromTrpc = (
  ctx: AppContext,
  requestedTenantId?: string
): AuthContext => {
  if (ctx.authorization.type === "user") {
    return {
      tenantId: ctx.authorization.userId,
      actorId: ctx.authorization.userId,
      scopes: ["w3c:tokens:read", "w3c:tokens:write"],
    };
  }
  if (ctx.authorization.type === "token") {
    return {
      tenantId: ctx.authorization.ownerId,
      actorId: ctx.authorization.ownerId,
      scopes: ["w3c:tokens:read", "w3c:tokens:write"],
    };
  }
  if (ctx.authorization.type === "service" && ctx.authorization.isServiceCall) {
    return {
      tenantId: requestedTenantId ?? "",
      actorId: "webstudio-service",
      scopes: ["w3c:tokens:read", "w3c:tokens:write"],
    };
  }
  return {
    tenantId: "",
    actorId: "",
    scopes: [],
  };
};

export const w3cDesignTokenRouter = router({
  compile: procedure
    .input(
      z
        .object({
          tenantId: z.string().min(1),
          idempotencyKey: z.string().min(1).optional(),
        })
        .passthrough()
    )
    .mutation(async ({ input, ctx }) => {
      const auth = buildAuthContextFromTrpc(ctx, input.tenantId);
      return getProcedures().compile(auth, input);
    }),

  getExecution: procedure
    .input(
      z.object({
        tenantId: z.string().min(1),
        executionId: z.string().min(1),
      })
    )
    .query(async ({ input, ctx }) => {
      const auth = buildAuthContextFromTrpc(ctx, input.tenantId);
      return getProcedures().getExecution(auth, input);
    }),

  listExecutions: procedure
    .input(
      z.object({
        tenantId: z.string().min(1),
        limit: z.number().int().min(1).max(500).optional(),
      })
    )
    .query(async ({ input, ctx }) => {
      const auth = buildAuthContextFromTrpc(ctx, input.tenantId);
      return getProcedures().listExecutions(auth, input);
    }),

  health: procedure.query(() => {
    return getProcedures().health();
  }),
});

export type W3cDesignTokenRouter = typeof w3cDesignTokenRouter;
