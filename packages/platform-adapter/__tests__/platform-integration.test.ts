import { beforeEach, describe, expect, it } from "vitest";
import * as routeModule from "../../../apps/builder/app/routes/api.v2.rj_webstudio.final-platform-integration";
import {
  CLOUDEVENTS_SPEC_VERSION,
  IDEMPOTENCY_CONFLICT_CODE,
  MAX_FALLBACK_LATENCY_MS,
  MAX_SDK_HOP_OVERHEAD_MS,
  P5_COL_ID,
  P5_CONTRACT_VERSION,
  P5_E2E_WORKFLOW_CHAIN,
  P5_ENTITY_TABLE,
  P5_INTEGRATION_EVENT_TYPE,
  P5_PARTICIPATING_REPOS,
  P5_PLATFORM_ID,
  P5_PLATFORM_NAME,
  P5_SDK_NAME,
  P5_SIBLING_REPOS,
  PROVIDER_UNAVAILABLE_CODE,
  PlatformAdapter,
  PlatformBridgeError,
  StandaloneFallbackGuard,
  TENANT_ACCESS_DENIED_CODE,
  createOidcRebacToken,
  createProviderUnavailableError,
  generateTraceparent,
  isValidTraceparent,
  parseTraceparent,
  resetPlatformBridgeRuntimeState,
} from "../index";

describe("R05-F40: Final Platform Integration — P5 Atelier Creative Studio", () => {
  beforeEach(() => {
    resetPlatformBridgeRuntimeState();
  });

  it("bootstraps PlatformAdapter with OIDC JWT + R22 ReBAC claims and initializes entity binding", () => {
    const token = createOidcRebacToken({
      tenant_id: "tenant-alpha",
      zed_token: "r22_zed_alpha_001",
    });

    const adapter = PlatformAdapter.bootstrap(token);
    const claims = adapter.getClaims();

    expect(claims.tenant_id).toBe("tenant-alpha");
    expect(claims.platform_id).toBe(P5_PLATFORM_ID);
    expect(claims.zed_token).toBe("r22_zed_alpha_001");

    const binding = adapter.getBinding("tenant-alpha");
    expect(binding).not.toBeNull();
    expect(binding?.tenant_id).toBe("tenant-alpha");
    expect(binding?.platform_id).toBe("P5");
    expect(binding?.binding_status).toBe("ACTIVE");
    expect(binding?.zed_token).toBe("r22_zed_alpha_001");
    expect(typeof binding?.updated_at).toBe("string");
  });

  it("declares exact P5 participating repos and executes the full E2E workflow chain", async () => {
    expect(P5_PARTICIPATING_REPOS).toEqual([
      "R05",
      "R09",
      "R17",
      "R23",
      "R30",
      "R36",
    ]);
    expect(P5_E2E_WORKFLOW_CHAIN).toEqual([
      "R17",
      "R31",
      "R23",
      "R02",
      "R09",
      "R30",
      "R05/R36",
      "R12",
    ]);

    const token = createOidcRebacToken({
      tenant_id: "tenant-p5",
      zed_token: "r22_zed_p5_999",
    });
    const adapter = PlatformAdapter.bootstrap(token);
    const incomingTrace = generateTraceparent(true);

    const result = await adapter.executeWorkflow({
      tenantId: "tenant-p5",
      projectId: "proj-atelier-01",
      traceparent: incomingTrace,
      payload: { campaign: "spring-launch" },
    });

    expect(result.ok).toBe(true);
    expect(result.status).toBe(200);
    expect(result.platformId).toBe("P5");
    expect(result.platformName).toBe(P5_PLATFORM_NAME);
    expect(result.contract).toBe(P5_CONTRACT_VERSION);
    expect(result.colId).toBe(P5_COL_ID);
    expect(result.sdk).toBe(P5_SDK_NAME);
    expect(result.entityTable).toBe(P5_ENTITY_TABLE);
    expect(result.degraded).toBe(false);
    expect(result.standaloneMode).toBe(false);
    expect(result.unhandledErrors).toBe(0);
    expect(result.stages.map((s) => s.stage)).toEqual([
      "R17",
      "R31",
      "R23",
      "R02",
      "R09",
      "R30",
      "R05/R36",
      "R12",
    ]);
    expect(result.stages.every((s) => s.status === "COMPLETED")).toBe(true);
    expect(result.stages.every((s) => s.scopedTokenIssued)).toBe(true);
    expect(result.binding.binding_status).toBe("ACTIVE");
    expect(result.binding.zed_token).toBe("r22_zed_p5_999");
  });

  it("emits CloudEvents 1.0 with W3C traceparent propagation within <25ms SDK/event hop SLA", async () => {
    const token = createOidcRebacToken({
      tenant_id: "tenant-trace",
      zed_token: "r22_zed_trace",
    });
    const adapter = PlatformAdapter.bootstrap(token);
    const incomingTrace =
      "00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01";

    const result = await adapter.executeWorkflow({
      tenantId: "tenant-trace",
      projectId: "proj-trace",
      traceparent: incomingTrace,
    });

    const { cloudEvent } = result;
    expect(cloudEvent.event.specversion).toBe(CLOUDEVENTS_SPEC_VERSION);
    expect(cloudEvent.event.type).toBe(P5_INTEGRATION_EVENT_TYPE);
    expect(cloudEvent.event.contract).toBe("contracts.platform.sdk.p1_p8.v1");
    expect(cloudEvent.event.sdk).toBe("@atelier/r05-webstudio-sdk");
    expect(cloudEvent.event.tenantid).toBe("tenant-trace");
    expect(cloudEvent.event.platformid).toBe("P5");

    expect(isValidTraceparent(cloudEvent.traceparent)).toBe(true);
    const parsedIncoming = parseTraceparent(incomingTrace);
    const parsedEmitted = parseTraceparent(cloudEvent.traceparent);
    expect(parsedEmitted?.traceId).toBe(parsedIncoming?.traceId);
    expect(parsedEmitted?.spanId).not.toBe(parsedIncoming?.spanId);

    expect(cloudEvent.slaBudgetMs).toBe(MAX_SDK_HOP_OVERHEAD_MS);
    expect(cloudEvent.hopOverheadMs).toBeLessThan(MAX_SDK_HOP_OVERHEAD_MS);
    expect(cloudEvent.withinSla).toBe(true);
  });

  it("survives chaos drill (OWNxx_PROVIDER_UNAVAILABLE) with <500ms standalone fallback and 0 unhandled errors", async () => {
    const token = createOidcRebacToken({
      tenant_id: "tenant-chaos",
      zed_token: "r22_zed_chaos",
    });

    const guard = new StandaloneFallbackGuard();
    const adapter = PlatformAdapter.bootstrap(token, { fallbackGuard: guard });

    const result = await adapter.executeWorkflow({
      tenantId: "tenant-chaos",
      projectId: "proj-chaos-01",
      stageHandlers: {
        R09: () => {
          throw createProviderUnavailableError("R09");
        },
        R30: () => {
          throw createProviderUnavailableError("R30");
        },
        "R05/R36": () => {
          throw createProviderUnavailableError("R36");
        },
      },
    });

    expect(result.ok).toBe(true);
    expect(result.degraded).toBe(true);
    expect(result.standaloneMode).toBe(true);
    expect(result.unhandledErrors).toBe(0);
    expect(result.maxFallbackLatencyMs).toBeLessThan(MAX_FALLBACK_LATENCY_MS);
    expect(result.binding.binding_status).toBe("DEGRADED_STANDALONE");

    const r09Stage = result.stages.find((s) => s.stage === "R09");
    const r30Stage = result.stages.find((s) => s.stage === "R30");
    const r05r36Stage = result.stages.find((s) => s.stage === "R05/R36");
    expect(r09Stage?.degraded).toBe(true);
    expect(r09Stage?.standaloneMode).toBe(true);
    expect(r09Stage?.errorCode).toBe(PROVIDER_UNAVAILABLE_CODE);
    expect(r30Stage?.degraded).toBe(true);
    expect(r05r36Stage?.output["localWebstudioAuthoritative"]).toBe(true);

    expect(guard.getCircuitStatus("R09").state).toBe("OPEN");
    expect(guard.getCircuitStatus("R30").state).toBe("OPEN");
    expect(guard.getCircuitStatus("R36").state).toBe("OPEN");

    // Verify full-platform sibling outage across all 8 sibling repos
    guard.simulateOutage(P5_SIBLING_REPOS);
    const totalOutageResult = await adapter.executeWorkflow({
      tenantId: "tenant-chaos",
      projectId: "proj-chaos-total",
    });
    expect(totalOutageResult.ok).toBe(true);
    expect(totalOutageResult.degraded).toBe(true);
    expect(totalOutageResult.standaloneMode).toBe(true);
    expect(totalOutageResult.unhandledErrors).toBe(0);
    expect(totalOutageResult.maxFallbackLatencyMs).toBeLessThan(
      MAX_FALLBACK_LATENCY_MS
    );
    expect(totalOutageResult.stages.every((s) => s.standaloneMode)).toBe(true);
  });

  it("enforces OIDC/ReBAC cross-repo token scoping and strict IDOR 403 TENANT_ACCESS_DENIED", async () => {
    const token = createOidcRebacToken({
      tenant_id: "tenant-owner",
      zed_token: "r22_zed_owner",
      allowed_repos: ["R05", "R09", "R17", "R23", "R30", "R36"],
    });
    const adapter = PlatformAdapter.bootstrap(token);

    const scopedR09 = adapter.mintScopedRepoToken("R09");
    expect(scopedR09.split(".").length).toBe(3);

    expect(() => adapter.mintScopedRepoToken("R12")).toThrowError(
      PlatformBridgeError
    );

    expect(() => adapter.getBinding("tenant-victim")).toThrowError(
      PlatformBridgeError
    );
    try {
      adapter.getBinding("tenant-victim");
    } catch (error: unknown) {
      expect(error).toBeInstanceOf(PlatformBridgeError);
      const bridgeError = error as PlatformBridgeError;
      expect(bridgeError.status).toBe(403);
      expect(bridgeError.code).toBe(TENANT_ACCESS_DENIED_CODE);
    }

    await expect(
      adapter.executeWorkflow({
        tenantId: "tenant-victim",
        projectId: "proj-idor",
      })
    ).rejects.toMatchObject({
      status: 403,
      code: TENANT_ACCESS_DENIED_CODE,
    });
  });

  it("enforces idempotency replay on identical payload and 409 conflict on mismatched payload", async () => {
    const token = createOidcRebacToken({
      tenant_id: "tenant-idem",
      zed_token: "r22_zed_idem",
    });
    const adapter = PlatformAdapter.bootstrap(token);

    const first = await adapter.executeWorkflow({
      tenantId: "tenant-idem",
      projectId: "proj-idem",
      idempotencyKey: "idem-key-001",
      payload: { version: 1, layout: "hero" },
    });
    expect(first.idempotencyReplayed).toBe(false);

    const replay = await adapter.executeWorkflow({
      tenantId: "tenant-idem",
      projectId: "proj-idem",
      idempotencyKey: "idem-key-001",
      payload: { layout: "hero", version: 1 },
    });
    expect(replay.idempotencyReplayed).toBe(true);
    expect(replay.cloudEvent.event.id).toBe(first.cloudEvent.event.id);
    expect(adapter.getEmitter().getEmittedEvents().length).toBe(1);

    await expect(
      adapter.executeWorkflow({
        tenantId: "tenant-idem",
        projectId: "proj-idem",
        idempotencyKey: "idem-key-001",
        payload: { version: 2, layout: "pricing" },
      })
    ).rejects.toMatchObject({
      status: 409,
      code: IDEMPOTENCY_CONFLICT_CODE,
    });
  });

  it("exposes thin Remix route exporting ONLY loader and action with full HTTP contract", async () => {
    const exportedKeys = Object.keys(routeModule).sort();
    expect(exportedKeys).toEqual(["action", "loader"]);

    const token = createOidcRebacToken({
      tenant_id: "tenant-http",
      zed_token: "r22_zed_http",
    });

    // GET loader -> 200
    const getRequest = new Request(
      "https://studio.atelier.local/api/v2/rj_webstudio/final-platform-integration?tenant_id=tenant-http",
      {
        method: "GET",
        headers: {
          authorization: `Bearer ${token}`,
        },
      }
    );
    const getResponse = await routeModule.loader({ request: getRequest });
    expect(getResponse.status).toBe(200);
    const getBody = (await getResponse.json()) as Record<string, unknown>;
    expect(getBody["platformId"]).toBe("P5");
    expect(getBody["entityTable"]).toBe(P5_ENTITY_TABLE);

    // GET loader cross-tenant IDOR -> 403
    const idorRequest = new Request(
      "https://studio.atelier.local/api/v2/rj_webstudio/final-platform-integration?tenant_id=tenant-other",
      {
        method: "GET",
        headers: {
          authorization: `Bearer ${token}`,
        },
      }
    );
    const idorResponse = await routeModule.loader({ request: idorRequest });
    expect(idorResponse.status).toBe(403);
    const idorBody = (await idorResponse.json()) as {
      readonly error: { readonly code: string };
    };
    expect(idorBody.error.code).toBe(TENANT_ACCESS_DENIED_CODE);

    // POST action -> 200
    const postRequest = new Request(
      "https://studio.atelier.local/api/v2/rj_webstudio/final-platform-integration",
      {
        method: "POST",
        headers: {
          authorization: `Bearer ${token}`,
          "content-type": "application/json",
          "idempotency-key": "http-idem-1",
        },
        body: JSON.stringify({
          tenant_id: "tenant-http",
          project_id: "proj-http-1",
          payload: { publish: true },
        }),
      }
    );
    const postResponse = await routeModule.action({ request: postRequest });
    expect(postResponse.status).toBe(200);
    expect(postResponse.headers.get("x-idempotency-replayed")).toBe("false");

    // POST action idempotency replay -> 200 with header true
    const replayRequest = new Request(
      "https://studio.atelier.local/api/v2/rj_webstudio/final-platform-integration",
      {
        method: "POST",
        headers: {
          authorization: `Bearer ${token}`,
          "content-type": "application/json",
          "idempotency-key": "http-idem-1",
        },
        body: JSON.stringify({
          tenant_id: "tenant-http",
          project_id: "proj-http-1",
          payload: { publish: true },
        }),
      }
    );
    const replayResponse = await routeModule.action({ request: replayRequest });
    expect(replayResponse.status).toBe(200);
    expect(replayResponse.headers.get("x-idempotency-replayed")).toBe("true");

    // POST action idempotency conflict -> 409
    const conflictRequest = new Request(
      "https://studio.atelier.local/api/v2/rj_webstudio/final-platform-integration",
      {
        method: "POST",
        headers: {
          authorization: `Bearer ${token}`,
          "content-type": "application/json",
          "idempotency-key": "http-idem-1",
        },
        body: JSON.stringify({
          tenant_id: "tenant-http",
          project_id: "proj-http-1",
          payload: { publish: false },
        }),
      }
    );
    const conflictResponse = await routeModule.action({
      request: conflictRequest,
    });
    expect(conflictResponse.status).toBe(409);

    // POST action chaos drill via HTTP -> 200 degraded standalone
    const chaosRequest = new Request(
      "https://studio.atelier.local/api/v2/rj_webstudio/final-platform-integration",
      {
        method: "POST",
        headers: {
          authorization: `Bearer ${token}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          tenant_id: "tenant-http",
          project_id: "proj-http-chaos",
          simulate_outage: ["R09", "R36"],
        }),
      }
    );
    const chaosResponse = await routeModule.action({ request: chaosRequest });
    expect(chaosResponse.status).toBe(200);
    const chaosBody = (await chaosResponse.json()) as {
      readonly degraded: boolean;
      readonly standaloneMode: boolean;
      readonly unhandledErrors: number;
    };
    expect(chaosBody.degraded).toBe(true);
    expect(chaosBody.standaloneMode).toBe(true);
    expect(chaosBody.unhandledErrors).toBe(0);
  });
});
