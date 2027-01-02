import type { Prisma } from "@webstudio-is/prisma-client";
import type {
  AuthGuardDependencies,
  R05Role,
  SessionLookupResult,
} from "./r05-auth-guard.server";

export const mapAuthorizationRelationToRoles = (
  relation: string
): readonly R05Role[] => {
  switch (relation) {
    case "own":
      return ["owner", "admin", "editor", "viewer"];
    case "administrators":
      return ["admin", "editor", "viewer"];
    case "editors":
    case "builders":
      return ["editor", "viewer"];
    case "viewers":
      return ["viewer"];
    default:
      return [];
  }
};

export type PrismaAuthLookupClient = Pick<
  Prisma.TransactionClient,
  "workspace" | "r05ApiKey"
>;

// Bearer grants and API keys can only narrow a current membership.
// A project share link never grants workspace-level access.
export const createPrismaAuthGuardDeps = (params: {
  db: PrismaAuthLookupClient;
  signingSecret: string;
  resolveSessionCookie: () => Promise<SessionLookupResult | null>;
}): AuthGuardDependencies => ({
  signingSecret: params.signingSecret,
  resolveSessionCookie: params.resolveSessionCookie,
  lookupApiKeyByHash: async (keyHash) => {
    const key = await params.db.r05ApiKey.findUnique({ where: { keyHash } });
    if (!key || key.revokedAt || key.expiresAt.getTime() <= Date.now()) {
      return null;
    }
    const { role } = key;
    if (role !== "admin" && role !== "editor" && role !== "viewer") {
      return null;
    }
    return {
      tokenId: key.id,
      actorId: key.actorId,
      tenantId: key.tenantId,
      roles: [role],
    };
  },
  currentRoles: async (actorId, tenantId) => {
    const workspace = await params.db.workspace.findFirst({
      where: { id: tenantId, isDeleted: false },
      select: {
        userId: true,
        members: {
          where: { userId: actorId, removedAt: null },
          select: { relation: true },
        },
      },
    });
    if (!workspace) {
      return [];
    }
    return mapAuthorizationRelationToRoles(
      workspace.userId === actorId
        ? "own"
        : (workspace.members[0]?.relation ?? "")
    );
  },
});
