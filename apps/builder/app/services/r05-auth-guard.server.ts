import { createHash, createHmac, timingSafeEqual } from "node:crypto";

export type R05Role = "viewer" | "editor" | "admin" | "owner";

const ROLE_WEIGHT: Readonly<Record<R05Role, number>> = {
  viewer: 1,
  editor: 2,
  admin: 3,
  owner: 4,
};

export interface VerifiedPrincipal {
  readonly actorId: string;
  readonly tenantId: string;
  readonly roles: readonly R05Role[];
  readonly authMethod: "api_key" | "bearer_hmac" | "session_cookie";
  readonly tokenId?: string;
}

export interface ApiKeyRecord {
  readonly tokenId: string;
  readonly tenantId: string;
  readonly actorId: string;
  readonly roles: readonly R05Role[];
  readonly revokedAt?: Date | null;
}

export interface SessionLookupResult {
  readonly actorId: string;
  readonly tenantId: string;
  readonly roles: readonly R05Role[];
}

export interface AuthGuardDependencies {
  readonly currentRoles?: (
    actorId: string,
    tenantId: string
  ) => Promise<readonly R05Role[]>;
  readonly lookupApiKeyByHash: (
    sha256HashHex: string
  ) => Promise<ApiKeyRecord | null>;
  readonly resolveSessionCookie: (
    cookieHeader: string
  ) => Promise<SessionLookupResult | null>;
  readonly signingSecret: string;
}

export interface AuthGuardOptions {
  readonly requiredRole?: R05Role;
  readonly expectedTenantId?: string;
}

export type AuthGuardOutcome =
  | { readonly ok: true; readonly principal: VerifiedPrincipal }
  | {
      readonly ok: false;
      readonly status: 401 | 403;
      readonly code:
        | "UNAUTHENTICATED"
        | "TENANT_MISMATCH"
        | "TENANT_HEADER_MISMATCH"
        | "FORBIDDEN_ROLE";
      readonly message: string;
      readonly response: Response;
    };

export const sha256Hex = (input: string): string =>
  createHash("sha256").update(input, "utf8").digest("hex");

export const buildNoStoreJsonResponse = (
  body: unknown,
  status: number
): Response =>
  new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      Pragma: "no-cache",
    },
  });

const failAuth = (
  status: 401 | 403,
  code:
    | "UNAUTHENTICATED"
    | "TENANT_MISMATCH"
    | "TENANT_HEADER_MISMATCH"
    | "FORBIDDEN_ROLE",
  message: string
): AuthGuardOutcome => ({
  ok: false,
  status,
  code,
  message,
  response: buildNoStoreJsonResponse({ error: { code, message } }, status),
});

export const signBearerToken = (
  payload: {
    readonly sub: string;
    readonly tenantId: string;
    readonly roles: readonly R05Role[];
    readonly exp: number;
  },
  signingSecret: string
): string => {
  const encoded = Buffer.from(JSON.stringify(payload), "utf8").toString(
    "base64url"
  );
  const sig = createHmac("sha256", signingSecret)
    .update(encoded, "utf8")
    .digest("base64url");
  return `${encoded}.${sig}`;
};

const verifySignedBearer = (
  token: string,
  signingSecret: string
): VerifiedPrincipal | null => {
  if (!signingSecret || signingSecret.length < 16) {
    return null;
  }
  const dotIdx = token.indexOf(".");
  if (dotIdx <= 0 || dotIdx !== token.lastIndexOf(".")) {
    return null;
  }
  const encoded = token.slice(0, dotIdx);
  const providedSig = token.slice(dotIdx + 1);
  const expectedSig = createHmac("sha256", signingSecret)
    .update(encoded, "utf8")
    .digest("base64url");

  const providedBuf = Buffer.from(providedSig, "utf8");
  const expectedBuf = Buffer.from(expectedSig, "utf8");
  if (
    providedBuf.length !== expectedBuf.length ||
    !timingSafeEqual(providedBuf, expectedBuf)
  ) {
    return null;
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(encoded, "base64url").toString("utf8"));
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object") {
    return null;
  }
  const obj = parsed as Record<string, unknown>;
  const sub = typeof obj.sub === "string" ? obj.sub.trim() : "";
  const tenantId = typeof obj.tenantId === "string" ? obj.tenantId.trim() : "";
  const exp = typeof obj.exp === "number" ? obj.exp : 0;
  const rawRoles = Array.isArray(obj.roles) ? obj.roles : [];
  const roles = rawRoles.filter(
    (r): r is R05Role =>
      typeof r === "string" &&
      Object.prototype.hasOwnProperty.call(ROLE_WEIGHT, r)
  );
  if (
    !sub ||
    !tenantId ||
    !Number.isSafeInteger(exp) ||
    exp <= Math.floor(Date.now() / 1000)
  ) {
    return null;
  }
  return {
    actorId: sub,
    tenantId,
    roles,
    authMethod: "bearer_hmac",
  };
};

const hasSufficientRole = (
  roles: readonly R05Role[],
  requiredRole: R05Role
): boolean => {
  if (roles.length === 0) {
    return false;
  }
  const minWeight = ROLE_WEIGHT[requiredRole];
  return roles.some((r) => ROLE_WEIGHT[r] >= minWeight);
};

/**
 * Centralized fail-closed server-side authentication, tenant isolation, and
 * RBAC guard. NEVER trusts raw x-tenant-id, x-actor-id, x-actor-roles, or
 * x-actor-permissions headers as authentication credentials.
 */
export const authenticateR05Request = async (
  request: Request,
  deps: AuthGuardDependencies,
  options: AuthGuardOptions = {}
): Promise<AuthGuardOutcome> => {
  let principal: VerifiedPrincipal | null = null;

  const rawApiKey =
    request.headers.get("x-api-key")?.trim() ||
    request.headers.get("x-auth-token")?.trim() ||
    "";
  const authHeader = request.headers.get("authorization")?.trim() ?? "";
  const cookieHeader = request.headers.get("cookie")?.trim() ?? "";

  if (rawApiKey.length > 0) {
    const record = await deps.lookupApiKeyByHash(sha256Hex(rawApiKey));
    if (record && !record.revokedAt) {
      principal = {
        actorId: record.actorId,
        tenantId: record.tenantId,
        roles: record.roles,
        authMethod: "api_key",
        tokenId: record.tokenId,
      };
    }
  } else if (authHeader.toLowerCase().startsWith("bearer ")) {
    const token = authHeader.slice(7).trim();
    if (token.includes(".")) {
      principal = verifySignedBearer(token, deps.signingSecret);
    } else if (token.length > 0) {
      const record = await deps.lookupApiKeyByHash(sha256Hex(token));
      if (record && !record.revokedAt) {
        principal = {
          actorId: record.actorId,
          tenantId: record.tenantId,
          roles: record.roles,
          authMethod: "api_key",
          tokenId: record.tokenId,
        };
      }
    }
  } else if (authHeader === "" && cookieHeader.length > 0) {
    if (
      !["HEAD", "GET"].includes(request.method) &&
      request.headers.get("origin") !== new URL(request.url).origin
    ) {
      return failAuth(403, "FORBIDDEN_ROLE", "Same-origin request required.");
    }
    const session = await deps.resolveSessionCookie(cookieHeader);
    if (session) {
      principal = {
        actorId: session.actorId,
        tenantId: session.tenantId,
        roles: session.roles,
        authMethod: "session_cookie",
      };
    }
  }

  if (!principal) {
    return failAuth(
      401,
      "UNAUTHENTICATED",
      "Valid API key, signed bearer token, or authenticated session cookie is required."
    );
  }

  // If caller supplies an advisory tenant header, reject any mismatch with verified principal
  const claimedTenantHeader = request.headers.get("x-tenant-id")?.trim();
  if (claimedTenantHeader && claimedTenantHeader !== principal.tenantId) {
    return failAuth(
      403,
      "TENANT_HEADER_MISMATCH",
      "Claimed tenant header does not match authenticated principal tenant."
    );
  }

  if (
    options.expectedTenantId &&
    options.expectedTenantId !== principal.tenantId
  ) {
    return failAuth(
      403,
      "TENANT_MISMATCH",
      "Authenticated principal cannot access resources outside its tenant."
    );
  }

  const selected = new URL(request.url).searchParams.getAll("workspaceId");
  if (
    selected.length > 1 ||
    (selected.length && selected[0] !== principal.tenantId)
  ) {
    return failAuth(403, "TENANT_MISMATCH", "Invalid workspace selection.");
  }
  if (deps.currentRoles) {
    const live = await deps.currentRoles(principal.actorId, principal.tenantId);
    principal = {
      ...principal,
      roles: principal.roles.filter((role) => hasSufficientRole(live, role)),
    };
  }
  const requiredRole = options.requiredRole ?? "viewer";
  if (!hasSufficientRole(principal.roles, requiredRole)) {
    return failAuth(
      403,
      "FORBIDDEN_ROLE",
      `Role '${requiredRole}' or higher is required.`
    );
  }

  return { ok: true, principal };
};
