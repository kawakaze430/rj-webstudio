import { beforeEach, describe, expect, it } from "vitest";
import {
  action as bootstrapAction,
  loader as bootstrapLoader,
} from "../../builder/app/routes/api.v2.session.bootstrap";
import {
  DTCG_TOKEN_OWNERSHIP_CODE,
  STANDALONE_CLOUDEVENT_TYPE,
  STANDALONE_ROUTES,
  WEBSHELL_CANONICAL_OWNER,
  WEBSHELL_CONTRACT_CODE,
  WEBSHELL_CONTRACT_ID,
  WORKSPACE_SESSIONS_ENTITY,
  authorizeTenantAccess,
  createApiMcpKeyManager,
  createCloudEventBus,
  createLiveEventStream,
  createOptimisticMutationManager,
  createTypedWebshellClient,
  evaluateCoreWebVitals,
  evaluateOnboardingChecklist,
  getL1BillingSummary,
  guardTenantSwitch,
  matchStandaloneRoute,
  resetStandaloneBootstrapRuntime,
  resolveStandaloneRouteHandler,
  searchCommandPalette,
  signSsoAssertion,
  validateWcag22AA,
  verifySsoSession,
  type CloudEventEnvelope,
  type RebacTuple,
  type SsoAssertionPayload,
  type SsoVerificationConfig,
  type TenantMembership,
  type VerifiedSession,
} from "../index";

const TEST_SECRET = "r05-f38-standalone-test-secret";
const TEST_ISSUER = "https://auth.webstudio.standalone";
const TEST_AUDIENCE = "webstudio-standalone-l1";

const VERIFY_CONFIG: SsoVerificationConfig = {
  secret: TEST_SECRET,
  expectedAudience: TEST_AUDIENCE,
  allowedIssuers: [TEST_ISSUER],
  nowMs: 1_760_000_000_000,
};

const makeSession = (overrides?: Partial<VerifiedSession>): VerifiedSession => {
  return {
    sessionId: "sess_01",
    userId: "user_alice",
    email: "alice@acme.dev",
    tenantId: "tenant_acme",
    provider: "oidc",
    issuer: TEST_ISSUER,
    roles: ["owner"],
    permissions: [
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
    mfaVerified: true,
    issuedAt: 1_759_999_000_000,
    expiresAt: 1_760_003_600_000,
    ...overrides,
  };
};

describe("R05-F38 Standalone Web Application", () => {
  beforeEach(() => {
    resetStandaloneBootstrapRuntime();
  });

  describe("Route architecture (/dashboard, /builder/:id, /tokens, /cms, /publish)", () => {
    it("matches and resolves all 5 standalone routes with DTCG OWN-13 tokens", () => {
      expect(STANDALONE_ROUTES).toHaveLength(5);

      const session = makeSession();
      const paths = [
        "/dashboard",
        "/builder/site_hero_42",
        "/tokens",
        "/cms",
        "/publish",
      ];

      for (const path of paths) {
        const match = matchStandaloneRoute(path);
        expect(match.matched).toBe(true);

        const resolved = resolveStandaloneRouteHandler({
          pathname: path,
          session,
          targetTenantId: "tenant_acme",
        });
        expect(resolved.ok).toBe(true);
      }

      const builderMatch = matchStandaloneRoute("/builder/site_hero_42");
      expect(builderMatch.matched).toBe(true);
      if (builderMatch.matched) {
        expect(builderMatch.params.id).toBe("site_hero_42");
      }

      const tokensResult = resolveStandaloneRouteHandler({
        pathname: "/tokens",
        session,
        targetTenantId: "tenant_acme",
      });
      expect(tokensResult.ok).toBe(true);
      if (tokensResult.ok && tokensResult.payload.routeId === "tokens") {
        expect(tokensResult.payload.tokenSet.owner).toBe(
          WEBSHELL_CANONICAL_OWNER
        );
        expect(tokensResult.payload.tokenSet.ownershipCode).toBe(
          DTCG_TOKEN_OWNERSHIP_CODE
        );
        expect(
          tokensResult.payload.tokenSet.tokens["color.brand.accent"]?.$type
        ).toBe("color");
      }

      const builderOffline = resolveStandaloneRouteHandler({
        pathname: "/builder/site_hero_42",
        session,
        targetTenantId: "tenant_acme",
        offlineServices: ["r11_multiplayer"],
      });
      expect(builderOffline.ok).toBe(true);
      if (builderOffline.ok && builderOffline.payload.routeId === "builder") {
        expect(builderOffline.payload.canvas.mode).toBe("wysiwyg");
        expect(builderOffline.payload.canvas.cssInspectorEnabled).toBe(true);
        expect(builderOffline.payload.multiplayer.connected).toBe(false);
        expect(builderOffline.payload.multiplayer.fallbackMode).toBe(
          "local_single_user"
        );
      }

      const unknown = resolveStandaloneRouteHandler({
        pathname: "/unknown-path",
        session,
        targetTenantId: "tenant_acme",
      });
      expect(unknown.ok).toBe(false);
      if (!unknown.ok) {
        expect(unknown.status).toBe(404);
      }
    });
  });

  describe("Global Cmd/Ctrl+K command palette", () => {
    it("ranks matching routes, tokens, and actions while filtering by RBAC permissions", () => {
      const ownerSession = makeSession();
      const publishSearch = searchCommandPalette("publish", ownerSession);
      expect(publishSearch.triggerShortcut).toBe("Cmd+K / Ctrl+K");
      expect(
        publishSearch.items.some((item) => item.id === "action:publish-now")
      ).toBe(true);
      expect(
        publishSearch.items.some((item) => item.id === "route:publish")
      ).toBe(true);

      const viewerSession = makeSession({
        roles: ["viewer"],
        permissions: ["workspace:read", "site:read", "tokens:read", "cms:read"],
      });
      const restrictedSearch = searchCommandPalette("key", viewerSession);
      expect(
        restrictedSearch.items.some(
          (item) => item.id === "action:create-api-key"
        )
      ).toBe(false);
    });
  });

  describe("Guided <2-min onboarding checklist & L1 billing console", () => {
    it("keeps total onboarding time under 120 seconds and tracks completion", () => {
      const initial = evaluateOnboardingChecklist([
        "create_workspace",
        "import_dtcg_tokens",
      ]);
      expect(initial.targetSeconds).toBe(120);
      expect(initial.totalEstimatedSeconds).toBeLessThan(120);
      expect(initial.withinTwoMinutes).toBe(true);
      expect(initial.completedCount).toBe(2);
      expect(initial.totalCount).toBe(5);
      expect(initial.completionPercent).toBe(40);
      expect(initial.remainingSeconds).toBe(70);

      const billing = getL1BillingSummary("tenant_acme", "team", {
        seatsUsed: 8,
        publishedSitesUsed: 6,
      });
      expect(billing.independentBilling).toBe(true);
      expect(billing.p5AtelierDependency).toBe(false);
      expect(billing.monthlyPriceUsd).toBe(99);
      expect(billing.seatsIncluded).toBe(20);
    });
  });

  describe("OIDC/SAML/Passkeys SSO + [SES-1] RBAC/ReBAC IDOR 403 & tenant switcher", () => {
    it("verifies OIDC, SAML, and Passkeys assertions and rejects tampered or weak passkeys", () => {
      const basePayload: SsoAssertionPayload = {
        sessionId: "sess_oidc_1",
        sub: "user_bob",
        email: "bob@acme.dev",
        tenantId: "tenant_acme",
        provider: "oidc",
        issuer: TEST_ISSUER,
        audience: TEST_AUDIENCE,
        roles: ["editor"],
        mfaVerified: true,
        issuedAt: 1_759_999_000_000,
        expiresAt: 1_760_003_600_000,
      };

      const oidcSigned = signSsoAssertion(basePayload, TEST_SECRET);
      const oidcResult = verifySsoSession(oidcSigned, VERIFY_CONFIG);
      expect(oidcResult.ok).toBe(true);

      const samlSigned = signSsoAssertion(
        { ...basePayload, provider: "saml" },
        TEST_SECRET
      );
      const samlResult = verifySsoSession(samlSigned, VERIFY_CONFIG);
      expect(samlResult.ok).toBe(true);

      const passkeySigned = signSsoAssertion(
        {
          ...basePayload,
          provider: "passkey",
          passkey: {
            credentialId: "cred_webauthn_99",
            userVerification: "required",
            signCount: 4,
          },
        },
        TEST_SECRET
      );
      const passkeyResult = verifySsoSession(passkeySigned, VERIFY_CONFIG);
      expect(passkeyResult.ok).toBe(true);

      const weakPasskey = signSsoAssertion(
        {
          ...basePayload,
          provider: "passkey",
          passkey: {
            credentialId: "cred_webauthn_99",
            userVerification: "discouraged",
            signCount: 0,
          },
        },
        TEST_SECRET
      );
      const weakPasskeyResult = verifySsoSession(weakPasskey, VERIFY_CONFIG);
      expect(weakPasskeyResult.ok).toBe(false);
      if (!weakPasskeyResult.ok) {
        expect(weakPasskeyResult.code).toBe("PASSKEY_VERIFICATION_FAILED");
      }

      const tampered = verifySsoSession(
        { payload: basePayload, signature: "0000deadbeef" },
        VERIFY_CONFIG
      );
      expect(tampered.ok).toBe(false);
      if (!tampered.ok) {
        expect(tampered.code).toBe("INVALID_SIGNATURE");
      }
    });

    it("enforces strict cross-tenant IDOR 403 TENANT_ACCESS_DENIED and supports ReBAC tuples", () => {
      const viewer = makeSession({
        userId: "user_viewer",
        tenantId: "tenant_alpha",
        roles: ["viewer"],
        permissions: ["workspace:read", "site:read", "tokens:read", "cms:read"],
      });

      const idorAttempt = authorizeTenantAccess(
        viewer,
        "tenant_beta",
        "workspace:read"
      );
      expect(idorAttempt.allowed).toBe(false);
      if (!idorAttempt.allowed) {
        expect(idorAttempt.status).toBe(403);
        expect(idorAttempt.code).toBe("TENANT_ACCESS_DENIED");
      }

      const rebacTuples: readonly RebacTuple[] = [
        {
          subject: "user:user_viewer",
          relation: "editor",
          object: "site:site_landing",
          tenantId: "tenant_alpha",
        },
      ];
      const rebacGrant = authorizeTenantAccess(
        viewer,
        "tenant_alpha",
        "site:publish",
        {
          resourceObject: "site:site_landing",
          rebacTuples,
        }
      );
      expect(rebacGrant.allowed).toBe(true);
      if (rebacGrant.allowed) {
        expect(rebacGrant.grantedBy).toBe("rebac");
      }

      const memberships: readonly TenantMembership[] = [
        {
          userId: "user_viewer",
          tenantId: "tenant_gamma",
          role: "admin",
          status: "active",
          requireMfa: true,
          allowedProviders: ["oidc", "passkey"],
        },
      ];

      const switchOk = guardTenantSwitch(viewer, "tenant_gamma", memberships);
      expect(switchOk.allowed).toBe(true);
      if (switchOk.allowed) {
        expect(switchOk.nextTenantId).toBe("tenant_gamma");
        expect(switchOk.activeRole).toBe("admin");
      }

      const switchBlocked = guardTenantSwitch(
        viewer,
        "tenant_unauthorized",
        memberships
      );
      expect(switchBlocked.allowed).toBe(false);
      if (!switchBlocked.allowed) {
        expect(switchBlocked.status).toBe(403);
        expect(switchBlocked.code).toBe("TENANT_ACCESS_DENIED");
      }
    });
  });

  describe("API/MCP key management", () => {
    it("creates, scope-checks, tenant-isolates, and revokes API and MCP keys", () => {
      const manager = createApiMcpKeyManager();
      const ownerA = makeSession({ tenantId: "tenant_a" });
      const ownerB = makeSession({
        userId: "user_mallory",
        tenantId: "tenant_b",
      });

      const created = manager.createKey({
        actor: ownerA,
        targetTenantId: "tenant_a",
        name: "MCP Design Sync",
        kind: "mcp",
        scopes: ["tokens:read", "site:read"],
      });
      expect(created.ok).toBe(true);
      if (!created.ok) {
        return;
      }

      expect(created.plaintextKey.startsWith("ws_mcp_")).toBe(true);

      const allowedCheck = manager.verifyKeyScope({
        plaintextKey: created.plaintextKey,
        targetTenantId: "tenant_a",
        requiredScope: "tokens:read",
      });
      expect(allowedCheck.allowed).toBe(true);

      const scopeDenied = manager.verifyKeyScope({
        plaintextKey: created.plaintextKey,
        targetTenantId: "tenant_a",
        requiredScope: "site:publish",
      });
      expect(scopeDenied.allowed).toBe(false);
      if (!scopeDenied.allowed) {
        expect(scopeDenied.status).toBe(403);
        expect(scopeDenied.code).toBe("SCOPE_DENIED");
      }

      const crossTenantKey = manager.verifyKeyScope({
        plaintextKey: created.plaintextKey,
        targetTenantId: "tenant_b",
        requiredScope: "tokens:read",
      });
      expect(crossTenantKey.allowed).toBe(false);
      if (!crossTenantKey.allowed) {
        expect(crossTenantKey.status).toBe(403);
        expect(crossTenantKey.code).toBe("TENANT_ACCESS_DENIED");
      }

      const crossTenantRevoke = manager.revokeKey({
        actor: ownerB,
        keyId: created.key.id,
      });
      expect(crossTenantRevoke.ok).toBe(false);
      if (!crossTenantRevoke.ok) {
        expect(crossTenantRevoke.status).toBe(403);
        expect(crossTenantRevoke.code).toBe("TENANT_ACCESS_DENIED");
      }

      const revoked = manager.revokeKey({
        actor: ownerA,
        keyId: created.key.id,
      });
      expect(revoked.ok).toBe(true);

      const afterRevoke = manager.verifyKeyScope({
        plaintextKey: created.plaintextKey,
        targetTenantId: "tenant_a",
        requiredScope: "tokens:read",
      });
      expect(afterRevoke.allowed).toBe(false);
      if (!afterRevoke.allowed) {
        expect(afterRevoke.code).toBe("KEY_REVOKED");
      }
    });
  });

  describe("Optimistic UI rollback, idempotency replay & 409 conflict, [SES-2] fallback, [SES-3] CloudEvents", () => {
    it("applies optimistic UI patch and deterministically rolls back on error", async () => {
      const manager = createOptimisticMutationManager({
        title: "Initial Site",
        published: false,
      });

      const failedResult = await manager.mutate({
        optimisticUpdater: (state) => ({
          ...state,
          title: "Renamed Optimistically",
        }),
        commit: async () => {
          expect(manager.getState().title).toBe("Renamed Optimistically");
          throw new Error("Network timeout");
        },
      });

      expect(failedResult.ok).toBe(false);
      expect(failedResult.rolledBack).toBe(true);
      expect(manager.getState().title).toBe("Initial Site");

      const okResult = await manager.mutate({
        optimisticUpdater: (state) => ({ ...state, published: true }),
        commit: async (next) => next,
      });
      expect(okResult.ok).toBe(true);
      expect(okResult.rolledBack).toBe(false);
      expect(manager.getState().published).toBe(true);
    });

    it("supports idempotency replay, 409 conflict, [SES-2] degraded fallback, and [SES-3] CloudEvents", async () => {
      const receivedEvents: CloudEventEnvelope[] = [];
      const eventBus = createCloudEventBus();
      const unsubscribe = eventBus.subscribe((evt) => {
        receivedEvents.push(evt);
      });

      const client = createTypedWebshellClient({ eventBus });
      expect(client.contractId).toBe(WEBSHELL_CONTRACT_ID);
      expect(client.contractCode).toBe(WEBSHELL_CONTRACT_CODE);
      expect(client.canonicalOwner).toBe(WEBSHELL_CANONICAL_OWNER);

      let callCount = 0;
      const first = await client.executeIdempotent(
        {
          tenantId: "tenant_acme",
          idempotencyKey: "idem_publish_001",
          method: "POST",
          path: "/api/v2/publish",
          payload: { siteId: "site_01", env: "production" },
        },
        async () => {
          callCount += 1;
          return { status: 201, data: { deployId: "dep_100" } };
        }
      );
      expect(first.ok).toBe(true);
      expect(first.idempotencyReplay).toBe(false);
      expect(callCount).toBe(1);

      const replay = await client.executeIdempotent(
        {
          tenantId: "tenant_acme",
          idempotencyKey: "idem_publish_001",
          method: "POST",
          path: "/api/v2/publish",
          payload: { siteId: "site_01", env: "production" },
        },
        async () => {
          callCount += 1;
          return { status: 201, data: { deployId: "dep_999" } };
        }
      );
      expect(replay.ok).toBe(true);
      expect(replay.idempotencyReplay).toBe(true);
      expect(callCount).toBe(1);
      if (replay.ok) {
        expect(replay.data.deployId).toBe("dep_100");
      }

      const conflict = await client.executeIdempotent(
        {
          tenantId: "tenant_acme",
          idempotencyKey: "idem_publish_001",
          method: "POST",
          path: "/api/v2/publish",
          payload: { siteId: "site_01", env: "preview" },
        },
        async () => ({ status: 201, data: { deployId: "dep_200" } })
      );
      expect(conflict.ok).toBe(false);
      if (!conflict.ok) {
        expect(conflict.status).toBe(409);
        expect(conflict.code).toBe("IDEMPOTENCY_CONFLICT");
      }

      const banner = client.setSiblingServiceStatus(
        "r14_edge_analytics",
        false
      );
      expect(banner.active).toBe(true);
      expect(banner.p5AtelierDependency).toBe(false);
      expect(banner.standaloneAvailable).toBe(true);

      const degraded = await client.executeIdempotent(
        {
          tenantId: "tenant_acme",
          idempotencyKey: "idem_analytics_001",
          method: "GET",
          path: "/api/v2/analytics",
          payload: { range: "7d" },
          siblingService: "r14_edge_analytics",
        },
        async () => {
          throw new Error("Should not call offline sibling");
        },
        () => ({ visitors: 0, mode: "standalone_local_cache" })
      );
      expect(degraded.ok).toBe(true);
      expect(degraded.degradedFallback).toBe(true);
      expect(degraded.banner.active).toBe(true);

      const liveStream = createLiveEventStream(eventBus);
      const { sseChunk } = liveStream.publishJob({
        jobId: "job_deploy_1",
        tenantId: "tenant_acme",
        kind: "publish",
        status: "succeeded",
        progressPercent: 100,
        message: "Deployed to 38 edge regions",
      });
      expect(sseChunk).toContain(`event: ${STANDALONE_CLOUDEVENT_TYPE}`);

      unsubscribe();
      expect(receivedEvents.length).toBeGreaterThanOrEqual(4);
      expect(
        receivedEvents.every((evt) => evt.type === STANDALONE_CLOUDEVENT_TYPE)
      ).toBe(true);
    });
  });

  describe("Core Web Vitals (LCP < 1.2s, CLS < 0.05, INP < 100ms) & WCAG 2.2 AA 0-critical", () => {
    it("evaluates CWV budgets and WCAG 2.2 AA accessibility compliance", () => {
      const passingCwv = evaluateCoreWebVitals({
        lcpMs: 920,
        cls: 0.02,
        inpMs: 64,
      });
      expect(passingCwv.passed).toBe(true);

      const failingCwv = evaluateCoreWebVitals({
        lcpMs: 1450,
        cls: 0.08,
        inpMs: 140,
      });
      expect(failingCwv.passed).toBe(false);
      expect(failingCwv.checks.lcp.passed).toBe(false);
      expect(failingCwv.checks.cls.passed).toBe(false);
      expect(failingCwv.checks.inp.passed).toBe(false);

      const passingA11y = validateWcag22AA([
        {
          id: "btn-publish",
          role: "button",
          accessibleName: "Publish site",
          contrastRatio: 7.2,
          keyboardFocusable: true,
          targetWidthPx: 40,
          targetHeightPx: 40,
        },
        {
          id: "hero-img",
          role: "img",
          accessibleName: "Standalone studio workspace preview",
        },
      ]);
      expect(passingA11y.standard).toBe("WCAG 2.2 AA");
      expect(passingA11y.passed).toBe(true);
      expect(passingA11y.criticalCount).toBe(0);

      const failingA11y = validateWcag22AA([
        {
          id: "btn-bad",
          role: "button",
          accessibleName: "",
          contrastRatio: 2.1,
          keyboardFocusable: false,
        },
      ]);
      expect(failingA11y.passed).toBe(false);
      expect(failingA11y.criticalCount).toBe(3);
    });
  });

  describe("Remix loader/action route contract (/api/v2/session/bootstrap)", () => {
    it("bootstraps rj_webstudio_web_workspace_sessions_f38, enforces IDOR 403, and handles idempotent POST updates", async () => {
      const getReq = new Request(
        "https://app.webstudio.dev/api/v2/session/bootstrap",
        {
          method: "GET",
          headers: {
            "x-tenant-id": "tenant_acme",
            "x-user-id": "user_alice",
            "x-sso-provider": "passkey",
            "x-roles": "owner",
            "x-offline-services": "r11_multiplayer",
          },
        }
      );

      const getRes = await bootstrapLoader({ request: getReq });
      expect(getRes.status).toBe(200);
      const getBody = (await getRes.json()) as {
        readonly ok: boolean;
        readonly contract: string;
        readonly entity: string;
        readonly p5AtelierDependency: boolean;
        readonly sessionRecord: {
          readonly id: string;
          readonly tenant_id: string;
          readonly user_id: string;
          readonly prefs_jsonb: { readonly theme: string };
        };
        readonly degradedBanner: { readonly active: boolean };
        readonly emittedEvent: { readonly type: string };
      };
      expect(getBody.ok).toBe(true);
      expect(getBody.contract).toBe(WEBSHELL_CONTRACT_ID);
      expect(getBody.entity).toBe(WORKSPACE_SESSIONS_ENTITY);
      expect(getBody.p5AtelierDependency).toBe(false);
      expect(getBody.sessionRecord.tenant_id).toBe("tenant_acme");
      expect(getBody.sessionRecord.user_id).toBe("user_alice");
      expect(getBody.degradedBanner.active).toBe(true);
      expect(getBody.emittedEvent.type).toBe(STANDALONE_CLOUDEVENT_TYPE);

      const idorReq = new Request(
        "https://app.webstudio.dev/api/v2/session/bootstrap",
        {
          method: "GET",
          headers: {
            "x-session-tenant-id": "tenant_acme",
            "x-tenant-id": "tenant_other",
            "x-user-id": "user_alice",
          },
        }
      );
      const idorRes = await bootstrapLoader({ request: idorReq });
      expect(idorRes.status).toBe(403);
      const idorBody = (await idorRes.json()) as { readonly code: string };
      expect(idorBody.code).toBe("TENANT_ACCESS_DENIED");

      const postHeaders = {
        "content-type": "application/json",
        "x-tenant-id": "tenant_acme",
        "x-user-id": "user_alice",
        "idempotency-key": "idem_prefs_01",
      };
      const postPayload = JSON.stringify({
        intent: "update_prefs",
        prefs: {
          theme: "light",
          lastRoute: "/tokens",
          completedOnboardingSteps: ["create_workspace", "import_dtcg_tokens"],
        },
      });

      const postRes1 = await bootstrapAction({
        request: new Request(
          "https://app.webstudio.dev/api/v2/session/bootstrap",
          {
            method: "POST",
            headers: postHeaders,
            body: postPayload,
          }
        ),
      });
      expect(postRes1.status).toBe(200);
      const postBody1 = (await postRes1.json()) as {
        readonly idempotencyReplay: boolean;
        readonly sessionRecord: {
          readonly prefs_jsonb: { readonly theme: string };
        };
      };
      expect(postBody1.idempotencyReplay).toBe(false);
      expect(postBody1.sessionRecord.prefs_jsonb.theme).toBe("light");

      const postRes2 = await bootstrapAction({
        request: new Request(
          "https://app.webstudio.dev/api/v2/session/bootstrap",
          {
            method: "POST",
            headers: postHeaders,
            body: postPayload,
          }
        ),
      });
      expect(postRes2.status).toBe(200);
      const postBody2 = (await postRes2.json()) as {
        readonly idempotencyReplay: boolean;
      };
      expect(postBody2.idempotencyReplay).toBe(true);

      const postConflict = await bootstrapAction({
        request: new Request(
          "https://app.webstudio.dev/api/v2/session/bootstrap",
          {
            method: "POST",
            headers: postHeaders,
            body: JSON.stringify({
              intent: "update_prefs",
              prefs: { theme: "system" },
            }),
          }
        ),
      });
      expect(postConflict.status).toBe(409);
      const conflictBody = (await postConflict.json()) as {
        readonly code: string;
      };
      expect(conflictBody.code).toBe("IDEMPOTENCY_CONFLICT");
    });
  });
});
