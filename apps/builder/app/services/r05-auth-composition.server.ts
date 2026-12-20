import type {
  ApiKeyRecord,
  AuthGuardDependencies,
  R05Role,
  SessionLookupResult,
} from "./r05-auth-guard.server";

export interface PrismaAuthLookupClient {
  readonly authorizationToken: {
    readonly findFirst: (args: {
      readonly where: {
        readonly OR: readonly (
          | { readonly token: string }
          | { readonly name: string }
        )[];
      };
      readonly select: {
        readonly token: true;
        readonly projectId: true;
        readonly relation: true;
        readonly project: {
          readonly select: {
            readonly workspaceId: true;
            readonly userId: true;
          };
        };
      };
    }) => Promise<{
      readonly token: string;
      readonly projectId: string;
      readonly relation: string;
      readonly project: {
        readonly workspaceId: string | null;
        readonly userId: string | null;
      } | null;
    } | null>;
  };
  readonly workspaceMember: {
    readonly findFirst: (args: {
      readonly where: {
        readonly userId: string;
        readonly removedAt: null;
      };
      readonly select: {
        readonly workspaceId: true;
        readonly relation: true;
      };
    }) => Promise<{
      readonly workspaceId: string;
      readonly relation: string;
    } | null>;
  };
}

export interface SessionReader {
  readonly getUserIdFromCookie: (
    cookieHeader: string
  ) => Promise<string | null>;
}

export const mapAuthorizationRelationToRoles = (
  relation: string
): readonly R05Role[] => {
  switch (relation) {
    case "administrators":
    case "admin": {
      return ["owner", "admin", "editor", "viewer"];
    }
    case "editors":
    case "edit":
    case "builders":
    case "build": {
      return ["editor", "viewer"];
    }
    case "viewers":
    case "view": {
      return ["viewer"];
    }
    default: {
      return [];
    }
  }
};

/**
 * Pure dependency-injected composition root wiring `authenticateR05Request`
 * directly to Prisma `AuthorizationToken` + `WorkspaceMember` tables, real
 * Remix session cookies, and validated `env.AUTH_SECRET` (never hardcoded).
 */
export const createPrismaAuthGuardDeps = (params: {
  readonly db: PrismaAuthLookupClient;
  readonly sessionReader: SessionReader;
  readonly signingSecret: string;
}): AuthGuardDependencies => ({
  signingSecret: params.signingSecret,
  lookupApiKeyByHash: async (
    sha256HashHex: string
  ): Promise<ApiKeyRecord | null> => {
    const record = await params.db.authorizationToken.findFirst({
      where: {
        OR: [{ token: sha256HashHex }, { name: `sha256:${sha256HashHex}` }],
      },
      select: {
        token: true,
        projectId: true,
        relation: true,
        project: {
          select: {
            workspaceId: true,
            userId: true,
          },
        },
      },
    });
    if (!record) {
      return null;
    }
    const tenantId = record.project?.workspaceId ?? record.projectId;
    const actorId = record.project?.userId ?? `token:${record.projectId}`;
    return {
      tokenId: record.token,
      tenantId,
      actorId,
      roles: mapAuthorizationRelationToRoles(record.relation),
      revokedAt: null,
    };
  },
  resolveSessionCookie: async (
    cookieHeader: string
  ): Promise<SessionLookupResult | null> => {
    const userId = await params.sessionReader.getUserIdFromCookie(cookieHeader);
    if (!userId) {
      return null;
    }
    const membership = await params.db.workspaceMember.findFirst({
      where: {
        userId,
        removedAt: null,
      },
      select: {
        workspaceId: true,
        relation: true,
      },
    });
    if (!membership) {
      return null;
    }
    return {
      actorId: userId,
      tenantId: membership.workspaceId,
      roles: mapAuthorizationRelationToRoles(membership.relation),
    };
  },
});
