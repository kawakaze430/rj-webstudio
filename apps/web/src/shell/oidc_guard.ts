import {
  createHash,
  createHmac,
  randomBytes,
  timingSafeEqual,
} from "node:crypto";

export type SsoProvider = "oidc" | "saml" | "passkey";

export type WorkspaceRole =
  | "owner"
  | "admin"
  | "editor"
  | "viewer"
  | "billing_admin"
  | "mcp_agent";

export type WorkspaceAction =
  | "workspace:read"
  | "workspace:write"
  | "site:read"
  | "site:write"
  | "site:publish"
  | "tokens:read"
  | "tokens:write"
  | "cms:read"
  | "cms:write"
  | "billing:read"
  | "billing:manage"
  | "keys:manage";

export type RebacTuple = {
  readonly subject: string;
  readonly relation: WorkspaceRole;
  readonly object: string;
  readonly tenantId: string;
};

export type SsoAssertionPayload = {
  readonly sessionId: string;
  readonly sub: string;
  readonly email: string;
  readonly tenantId: string;
  readonly provider: SsoProvider;
  readonly issuer: string;
  readonly audience: string;
  readonly roles: readonly WorkspaceRole[];
  readonly mfaVerified: boolean;
  readonly issuedAt: number;
  readonly expiresAt: number;
  readonly passkey?: {
    readonly credentialId: string;
    readonly userVerification: "required" | "preferred" | "discouraged";
    readonly signCount: number;
  };
};

export type SignedSsoAssertion = {
  readonly payload: SsoAssertionPayload;
  readonly signature: string;
};

export type VerifiedSession = {
  readonly sessionId: string;
  readonly userId: string;
  readonly email: string;
  readonly tenantId: string;
  readonly provider: SsoProvider;
  readonly issuer: string;
  readonly roles: readonly WorkspaceRole[];
  readonly permissions: readonly WorkspaceAction[];
  readonly mfaVerified: boolean;
  readonly issuedAt: number;
  readonly expiresAt: number;
};

export type SsoVerificationConfig = {
  readonly secret: string;
  readonly expectedAudience: string;
  readonly allowedIssuers: readonly string[];
  readonly nowMs?: number;
};

export type SsoVerificationResult =
  | {
      readonly ok: true;
      readonly session: VerifiedSession;
    }
  | {
      readonly ok: false;
      readonly status: 401 | 403;
      readonly code:
        | "INVALID_SIGNATURE"
        | "SESSION_EXPIRED"
        | "INVALID_ISSUER"
        | "INVALID_AUDIENCE"
        | "PASSKEY_VERIFICATION_FAILED";
      readonly reason: string;
    };

export type TenantAuthzResult =
  | {
      readonly allowed: true;
      readonly status: 200;
      readonly tenantId: string;
      readonly grantedBy: "rbac" | "rebac";
    }
  | {
      readonly allowed: false;
      readonly status: 403;
      readonly code: "TENANT_ACCESS_DENIED" | "INSUFFICIENT_PERMISSION";
      readonly reason: string;
    };

export type ApiKeyKind = "api" | "mcp";

export type ApiMcpKeyRecord = {
  readonly id: string;
  readonly tenantId: string;
  readonly createdBy: string;
  readonly name: string;
  readonly kind: ApiKeyKind;
  readonly keyPrefix: string;
  readonly keyHash: string;
  readonly scopes: readonly WorkspaceAction[];
  readonly createdAt: string;
  readonly expiresAt: string | null;
  readonly revokedAt: string | null;
};

export type SanitizedApiMcpKey = Omit<ApiMcpKeyRecord, "keyHash">;

export type KeyScopeCheckResult =
  | {
      readonly allowed: true;
      readonly status: 200;
      readonly key: SanitizedApiMcpKey;
    }
  | {
      readonly allowed: false;
      readonly status: 401 | 403;
      readonly code:
        | "INVALID_KEY"
        | "KEY_REVOKED"
        | "KEY_EXPIRED"
        | "TENANT_ACCESS_DENIED"
        | "SCOPE_DENIED";
      readonly reason: string;
    };

export type TenantMembership = {
  readonly userId: string;
  readonly tenantId: string;
  readonly role: WorkspaceRole;
  readonly status: "active" | "suspended";
  readonly requireMfa: boolean;
  readonly allowedProviders?: readonly SsoProvider[];
};

export type TenantSwitchResult =
  | {
      readonly allowed: true;
      readonly status: 200;
      readonly previousTenantId: string;
      readonly nextTenantId: string;
      readonly activeRole: WorkspaceRole;
      readonly permissions: readonly WorkspaceAction[];
    }
  | {
      readonly allowed: false;
      readonly status: 403;
      readonly code:
        | "TENANT_ACCESS_DENIED"
        | "MFA_REQUIRED"
        | "SSO_PROVIDER_NOT_ALLOWED";
      readonly reason: string;
    };

const ROLE_PERMISSIONS: Readonly<
  Record<WorkspaceRole, readonly WorkspaceAction[]>
> = {
  owner: [
    "workspace:read",
    "workspace:write",
    "site:read",
    "site:write",
    "site:publish",
    "tokens:read",
    "tokens:write",
    "cms:read",
    "cms:write",
    "billing:read",
    "billing:manage",
    "keys:manage",
  ],
  admin: [
    "workspace:read",
    "workspace:write",
    "site:read",
    "site:write",
    "site:publish",
    "tokens:read",
    "tokens:write",
    "cms:read",
    "cms:write",
    "billing:read",
    "keys:manage",
  ],
  editor: [
    "workspace:read",
    "site:read",
    "site:write",
    "site:publish",
    "tokens:read",
    "tokens:write",
    "cms:read",
    "cms:write",
  ],
  viewer: ["workspace:read", "site:read", "tokens:read", "cms:read"],
  billing_admin: ["workspace:read", "billing:read", "billing:manage"],
  mcp_agent: [
    "workspace:read",
    "site:read",
    "site:write",
    "tokens:read",
    "cms:read",
  ],
};

const hashValue = (value: string): string => {
  return createHash("sha256").update(value).digest("hex");
};

const canonicalizeAssertionPayload = (payload: SsoAssertionPayload): string => {
  return JSON.stringify({
    sessionId: payload.sessionId,
    sub: payload.sub,
    email: payload.email,
    tenantId: payload.tenantId,
    provider: payload.provider,
    issuer: payload.issuer,
    audience: payload.audience,
    roles: [...payload.roles].sort(),
    mfaVerified: payload.mfaVerified,
    issuedAt: payload.issuedAt,
    expiresAt: payload.expiresAt,
    passkey: payload.passkey ?? null,
  });
};

export const expandRolePermissions = (
  roles: readonly WorkspaceRole[]
): readonly WorkspaceAction[] => {
  const unique = new Set<WorkspaceAction>();
  for (const role of roles) {
    const actions = ROLE_PERMISSIONS[role];
    for (const action of actions) {
      unique.add(action);
    }
  }
  return [...unique];
};

export const signSsoAssertion = (
  payload: SsoAssertionPayload,
  secret: string
): SignedSsoAssertion => {
  const canonical = canonicalizeAssertionPayload(payload);
  const signature = createHmac("sha256", secret)
    .update(canonical)
    .digest("hex");
  return { payload, signature };
};

export const verifySsoSession = (
  assertion: SignedSsoAssertion,
  config: SsoVerificationConfig
): SsoVerificationResult => {
  const { payload, signature } = assertion;
  const nowMs = config.nowMs ?? Date.now();

  const expectedSig = createHmac("sha256", config.secret)
    .update(canonicalizeAssertionPayload(payload))
    .digest("hex");

  const sigBuf = Buffer.from(signature, "utf8");
  const expectedBuf = Buffer.from(expectedSig, "utf8");
  if (
    sigBuf.length !== expectedBuf.length ||
    !timingSafeEqual(sigBuf, expectedBuf)
  ) {
    return {
      ok: false,
      status: 401,
      code: "INVALID_SIGNATURE",
      reason: "SSO assertion signature verification failed",
    };
  }

  if (!config.allowedIssuers.includes(payload.issuer)) {
    return {
      ok: false,
      status: 401,
      code: "INVALID_ISSUER",
      reason: `Untrusted SSO issuer: ${payload.issuer}`,
    };
  }

  if (payload.audience !== config.expectedAudience) {
    return {
      ok: false,
      status: 401,
      code: "INVALID_AUDIENCE",
      reason: `Unexpected SSO audience: ${payload.audience}`,
    };
  }

  if (payload.expiresAt <= nowMs) {
    return {
      ok: false,
      status: 401,
      code: "SESSION_EXPIRED",
      reason: "SSO session has expired",
    };
  }

  if (payload.provider === "passkey") {
    const passkey = payload.passkey;
    if (
      !passkey ||
      passkey.credentialId.trim().length === 0 ||
      passkey.userVerification === "discouraged" ||
      passkey.signCount < 1
    ) {
      return {
        ok: false,
        status: 403,
        code: "PASSKEY_VERIFICATION_FAILED",
        reason:
          "Passkey WebAuthn assertion failed user verification or signCount check",
      };
    }
  }

  return {
    ok: true,
    session: {
      sessionId: payload.sessionId,
      userId: payload.sub,
      email: payload.email,
      tenantId: payload.tenantId,
      provider: payload.provider,
      issuer: payload.issuer,
      roles: [...payload.roles],
      permissions: expandRolePermissions(payload.roles),
      mfaVerified: payload.mfaVerified,
      issuedAt: payload.issuedAt,
      expiresAt: payload.expiresAt,
    },
  };
};

export const authorizeTenantAccess = (
  session: VerifiedSession,
  targetTenantId: string,
  action: WorkspaceAction,
  options?: {
    readonly resourceObject?: string;
    readonly rebacTuples?: readonly RebacTuple[];
  }
): TenantAuthzResult => {
  if (session.tenantId !== targetTenantId) {
    return {
      allowed: false,
      status: 403,
      code: "TENANT_ACCESS_DENIED",
      reason: `Cross-tenant IDOR blocked: session tenant '${session.tenantId}' cannot access '${targetTenantId}'`,
    };
  }

  if (session.permissions.includes(action)) {
    return {
      allowed: true,
      status: 200,
      tenantId: targetTenantId,
      grantedBy: "rbac",
    };
  }

  const resourceObject = options?.resourceObject;
  const tuples = options?.rebacTuples;
  if (resourceObject && tuples) {
    const subjectKey = `user:${session.userId}`;
    for (const tuple of tuples) {
      if (
        tuple.tenantId === targetTenantId &&
        tuple.subject === subjectKey &&
        tuple.object === resourceObject
      ) {
        const tuplePerms = ROLE_PERMISSIONS[tuple.relation];
        if (tuplePerms.includes(action)) {
          return {
            allowed: true,
            status: 200,
            tenantId: targetTenantId,
            grantedBy: "rebac",
          };
        }
      }
    }
  }

  return {
    allowed: false,
    status: 403,
    code: "INSUFFICIENT_PERMISSION",
    reason: `Missing required permission '${action}' in tenant '${targetTenantId}'`,
  };
};

export const guardTenantSwitch = (
  session: VerifiedSession,
  targetTenantId: string,
  memberships: readonly TenantMembership[]
): TenantSwitchResult => {
  const membership = memberships.find(
    (entry) =>
      entry.userId === session.userId && entry.tenantId === targetTenantId
  );

  if (!membership || membership.status !== "active") {
    return {
      allowed: false,
      status: 403,
      code: "TENANT_ACCESS_DENIED",
      reason: `User '${session.userId}' does not have an active membership in tenant '${targetTenantId}'`,
    };
  }

  if (membership.requireMfa && !session.mfaVerified) {
    return {
      allowed: false,
      status: 403,
      code: "MFA_REQUIRED",
      reason: `Tenant '${targetTenantId}' requires MFA verification before switching`,
    };
  }

  if (
    membership.allowedProviders &&
    membership.allowedProviders.length > 0 &&
    !membership.allowedProviders.includes(session.provider)
  ) {
    return {
      allowed: false,
      status: 403,
      code: "SSO_PROVIDER_NOT_ALLOWED",
      reason: `SSO provider '${session.provider}' is not permitted for tenant '${targetTenantId}'`,
    };
  }

  return {
    allowed: true,
    status: 200,
    previousTenantId: session.tenantId,
    nextTenantId: targetTenantId,
    activeRole: membership.role,
    permissions: expandRolePermissions([membership.role]),
  };
};

const sanitizeKeyRecord = (record: ApiMcpKeyRecord): SanitizedApiMcpKey => {
  return {
    id: record.id,
    tenantId: record.tenantId,
    createdBy: record.createdBy,
    name: record.name,
    kind: record.kind,
    keyPrefix: record.keyPrefix,
    scopes: record.scopes,
    createdAt: record.createdAt,
    expiresAt: record.expiresAt,
    revokedAt: record.revokedAt,
  };
};

export type ApiMcpKeyManager = {
  readonly createKey: (input: {
    readonly actor: VerifiedSession;
    readonly targetTenantId: string;
    readonly name: string;
    readonly kind: ApiKeyKind;
    readonly scopes: readonly WorkspaceAction[];
    readonly expiresAt?: string | null;
  }) =>
    | {
        readonly ok: true;
        readonly status: 201;
        readonly key: SanitizedApiMcpKey;
        readonly plaintextKey: string;
      }
    | {
        readonly ok: false;
        readonly status: 403;
        readonly code: "TENANT_ACCESS_DENIED" | "INSUFFICIENT_PERMISSION";
        readonly reason: string;
      };
  readonly revokeKey: (input: {
    readonly actor: VerifiedSession;
    readonly keyId: string;
  }) =>
    | {
        readonly ok: true;
        readonly status: 200;
        readonly key: SanitizedApiMcpKey;
      }
    | {
        readonly ok: false;
        readonly status: 403 | 404;
        readonly code:
          | "TENANT_ACCESS_DENIED"
          | "INSUFFICIENT_PERMISSION"
          | "KEY_NOT_FOUND";
        readonly reason: string;
      };
  readonly verifyKeyScope: (input: {
    readonly plaintextKey: string;
    readonly targetTenantId: string;
    readonly requiredScope: WorkspaceAction;
    readonly nowMs?: number;
  }) => KeyScopeCheckResult;
  readonly listKeys: (input: {
    readonly actor: VerifiedSession;
    readonly targetTenantId: string;
  }) =>
    | {
        readonly ok: true;
        readonly status: 200;
        readonly keys: readonly SanitizedApiMcpKey[];
      }
    | {
        readonly ok: false;
        readonly status: 403;
        readonly code: "TENANT_ACCESS_DENIED" | "INSUFFICIENT_PERMISSION";
        readonly reason: string;
      };
};

export const createApiMcpKeyManager = (): ApiMcpKeyManager => {
  const byId = new Map<string, ApiMcpKeyRecord>();
  const byHash = new Map<string, string>();

  const createKey: ApiMcpKeyManager["createKey"] = (input) => {
    const authz = authorizeTenantAccess(
      input.actor,
      input.targetTenantId,
      "keys:manage"
    );
    if (!authz.allowed) {
      return {
        ok: false,
        status: 403,
        code: authz.code,
        reason: authz.reason,
      };
    }

    const id = `key_${randomBytes(8).toString("hex")}`;
    const prefix = input.kind === "mcp" ? "ws_mcp_" : "ws_api_";
    const secretPart = randomBytes(24).toString("hex");
    const plaintextKey = `${prefix}${secretPart}`;
    const keyHash = hashValue(plaintextKey);

    const record: ApiMcpKeyRecord = {
      id,
      tenantId: input.targetTenantId,
      createdBy: input.actor.userId,
      name: input.name,
      kind: input.kind,
      keyPrefix: plaintextKey.slice(0, 14),
      keyHash,
      scopes: [...new Set(input.scopes)],
      createdAt: new Date().toISOString(),
      expiresAt: input.expiresAt ?? null,
      revokedAt: null,
    };

    byId.set(id, record);
    byHash.set(keyHash, id);

    return {
      ok: true,
      status: 201,
      key: sanitizeKeyRecord(record),
      plaintextKey,
    };
  };

  const revokeKey: ApiMcpKeyManager["revokeKey"] = (input) => {
    const existing = byId.get(input.keyId);
    if (!existing) {
      return {
        ok: false,
        status: 404,
        code: "KEY_NOT_FOUND",
        reason: `Key '${input.keyId}' not found`,
      };
    }

    const authz = authorizeTenantAccess(
      input.actor,
      existing.tenantId,
      "keys:manage"
    );
    if (!authz.allowed) {
      return {
        ok: false,
        status: 403,
        code: authz.code,
        reason: authz.reason,
      };
    }

    const updated: ApiMcpKeyRecord = {
      ...existing,
      revokedAt: existing.revokedAt ?? new Date().toISOString(),
    };
    byId.set(updated.id, updated);

    return {
      ok: true,
      status: 200,
      key: sanitizeKeyRecord(updated),
    };
  };

  const verifyKeyScope: ApiMcpKeyManager["verifyKeyScope"] = (input) => {
    const keyHash = hashValue(input.plaintextKey);
    const keyId = byHash.get(keyHash);
    if (!keyId) {
      return {
        allowed: false,
        status: 401,
        code: "INVALID_KEY",
        reason: "API/MCP key is invalid",
      };
    }

    const record = byId.get(keyId);
    if (!record) {
      return {
        allowed: false,
        status: 401,
        code: "INVALID_KEY",
        reason: "API/MCP key record not found",
      };
    }

    if (record.revokedAt !== null) {
      return {
        allowed: false,
        status: 401,
        code: "KEY_REVOKED",
        reason: `API/MCP key '${record.id}' has been revoked`,
      };
    }

    const nowMs = input.nowMs ?? Date.now();
    if (record.expiresAt !== null && Date.parse(record.expiresAt) <= nowMs) {
      return {
        allowed: false,
        status: 401,
        code: "KEY_EXPIRED",
        reason: `API/MCP key '${record.id}' has expired`,
      };
    }

    if (record.tenantId !== input.targetTenantId) {
      return {
        allowed: false,
        status: 403,
        code: "TENANT_ACCESS_DENIED",
        reason: `Cross-tenant API/MCP key usage denied for tenant '${input.targetTenantId}'`,
      };
    }

    if (!record.scopes.includes(input.requiredScope)) {
      return {
        allowed: false,
        status: 403,
        code: "SCOPE_DENIED",
        reason: `Key '${record.id}' lacks required scope '${input.requiredScope}'`,
      };
    }

    return {
      allowed: true,
      status: 200,
      key: sanitizeKeyRecord(record),
    };
  };

  const listKeys: ApiMcpKeyManager["listKeys"] = (input) => {
    const authz = authorizeTenantAccess(
      input.actor,
      input.targetTenantId,
      "keys:manage"
    );
    if (!authz.allowed) {
      return {
        ok: false,
        status: 403,
        code: authz.code,
        reason: authz.reason,
      };
    }

    const keys: SanitizedApiMcpKey[] = [];
    for (const record of byId.values()) {
      if (record.tenantId === input.targetTenantId) {
        keys.push(sanitizeKeyRecord(record));
      }
    }
    return {
      ok: true,
      status: 200,
      keys,
    };
  };

  return {
    createKey,
    revokeKey,
    verifyKeyScope,
    listKeys,
  };
};
