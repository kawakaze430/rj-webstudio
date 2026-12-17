import { createHash } from "node:crypto";
import { performance } from "node:perf_hooks";
import { describe, expect, it } from "vitest";
import {
  COLD_START_SLA_MS,
  CORE_UNIQUE_SCHEMA_VERSION,
  INSTALLED_EXTENSIONS_ENTITY,
  PLUGIN_RUNTIME_CLOUD_EVENT_TYPE,
  PLUGIN_RUNTIME_ROUTE,
  createSandboxedPluginRuntime,
  executeSandboxedHook,
  handlePluginRuntimeAction,
  handlePluginRuntimeLoader,
  validateHookInvokeInput,
  validatePluginInstallInput,
} from "../sandboxed_plugin_marketplace_hook_runtime_adapter";
import type {
  AuthContext,
  CloudEventEnvelope,
  HookInvokeRequest,
  PluginInstallRequest,
} from "../sandboxed_plugin_marketplace_hook_runtime_adapter";

const VALID_INTEGRITY_SHA256 = createHash("sha256")
  .update("rj-webstudio-plugin-seo-optimizer-v1.2.0")
  .digest("hex");

const TENANT_ALPHA_AUTH: AuthContext = {
  tenantId: "tenant-alpha",
  actorId: "actor:alice",
};

const TENANT_BETA_AUTH: AuthContext = {
  tenantId: "tenant-beta",
  actorId: "actor:bob",
};

const buildInstallRequest = (
  overrides?: Partial<PluginInstallRequest>
): PluginInstallRequest => {
  return {
    schemaVersion: CORE_UNIQUE_SCHEMA_VERSION,
    operation: "install",
    tenantId: "tenant-alpha",
    actorId: "actor:alice",
    pluginId: "seo-optimizer",
    version: "1.2.0",
    name: "SEO Optimizer Extension",
    capabilities: ["canvas:read", "dom:inspect", "publish:hook"],
    hooks: ["beforePublish", "onComponentRender"],
    maxMemoryMb: 32,
    timeoutMs: 100,
    integritySha256: VALID_INTEGRITY_SHA256,
    idempotencyKey: "install-seo-0001",
    critical: false,
    ...overrides,
  };
};

const buildInvokeRequest = (
  overrides?: Partial<HookInvokeRequest>
): HookInvokeRequest => {
  return {
    schemaVersion: CORE_UNIQUE_SCHEMA_VERSION,
    operation: "invoke",
    tenantId: "tenant-alpha",
    actorId: "actor:alice",
    pluginId: "seo-optimizer",
    hookName: "beforePublish",
    requestedCapabilities: ["canvas:read", "publish:hook"],
    payload: {
      projectId: "proj-101",
      pageSlug: "/pricing",
      title: "Pricing",
    },
    idempotencyKey: "invoke-seo-0001",
    critical: false,
    ...overrides,
  };
};

describe("R05-F32 Sandboxed Plugin & Marketplace Hook Runtime", () => {
  describe("Core-Unique (internal.core.v1) schema validation", () => {
    it("accepts valid plugin install and hook invoke payloads", () => {
      const installValidation = validatePluginInstallInput(
        buildInstallRequest()
      );
      expect(installValidation.ok).toBe(true);

      const invokeValidation = validateHookInvokeInput(buildInvokeRequest());
      expect(invokeValidation.ok).toBe(true);
    });

    it("rejects wrong schemaVersion, invalid integrity digest, unknown capabilities, and out-of-range limits", () => {
      const invalidInstall = validatePluginInstallInput({
        ...buildInstallRequest(),
        schemaVersion: "internal.core.v2",
        capabilities: ["canvas:read", "root:exec"],
        hooks: ["beforePublish", "onKernelPanic"],
        maxMemoryMb: 512,
        timeoutMs: 0,
        integritySha256: "not-a-sha256",
        idempotencyKey: "short",
      });

      expect(invalidInstall.ok).toBe(false);
      if (!invalidInstall.ok) {
        expect(invalidInstall.errors.length).toBeGreaterThanOrEqual(6);
      }

      const invalidInvoke = validateHookInvokeInput({
        ...buildInvokeRequest(),
        schemaVersion: "v0",
        requestedCapabilities: ["fs:write"],
        payload: "not-an-object",
      });

      expect(invalidInvoke.ok).toBe(false);
      if (!invalidInvoke.ok) {
        expect(invalidInvoke.errors.length).toBeGreaterThanOrEqual(3);
      }
    });
  });

  describe("Capability-manifest sandboxing & privilege-escalation denial", () => {
    it("executes hook deterministically within declared capability allowlist", () => {
      const runtime = createSandboxedPluginRuntime();
      const installRes = runtime.installPlugin(
        buildInstallRequest(),
        TENANT_ALPHA_AUTH
      );
      expect(installRes.ok).toBe(true);
      if (!installRes.ok) {
        return;
      }
      expect(installRes.data.entity).toBe(INSTALLED_EXTENSIONS_ENTITY);

      const invokeRes = runtime.invokeHook(
        buildInvokeRequest(),
        TENANT_ALPHA_AUTH
      );
      expect(invokeRes.ok).toBe(true);
      if (!invokeRes.ok) {
        return;
      }

      expect(invokeRes.status).toBe(200);
      expect(invokeRes.data.status).toBe("EXECUTED");
      expect(invokeRes.data.degraded).toBe(false);
      expect(invokeRes.data.fallbackReason).toBeNull();
      expect(invokeRes.data.grantedCapabilities).toEqual([
        "canvas:read",
        "publish:hook",
      ]);
      expect(invokeRes.data.outputDigestSha256).toMatch(/^[a-f0-9]{64}$/);

      const secondInvoke = runtime.invokeHook(
        buildInvokeRequest({ idempotencyKey: "invoke-seo-0002" }),
        TENANT_ALPHA_AUTH
      );
      expect(secondInvoke.ok).toBe(true);
      if (secondInvoke.ok) {
        expect(secondInvoke.data.outputDigestSha256).toBe(
          invokeRes.data.outputDigestSha256
        );
      }
    });

    it("denies undeclared capability escalation with 403 CAPABILITY_DENIED", () => {
      const runtime = createSandboxedPluginRuntime();
      const installRes = runtime.installPlugin(
        buildInstallRequest({
          capabilities: ["canvas:read"],
        }),
        TENANT_ALPHA_AUTH
      );
      expect(installRes.ok).toBe(true);

      const escalationRes = runtime.invokeHook(
        buildInvokeRequest({
          requestedCapabilities: ["canvas:read", "cms:write"],
          idempotencyKey: "invoke-escalation-01",
        }),
        TENANT_ALPHA_AUTH
      );

      expect(escalationRes.ok).toBe(false);
      if (!escalationRes.ok) {
        expect(escalationRes.status).toBe(403);
        expect(escalationRes.errorCode).toBe("CAPABILITY_DENIED");
        expect(escalationRes.details?.["deniedCapabilities"]).toEqual([
          "cms:write",
        ]);
      }
    });

    it("denies undeclared lifecycle hook and enforces memory and timeout guards", () => {
      const runtime = createSandboxedPluginRuntime();
      runtime.installPlugin(
        buildInstallRequest({
          hooks: ["beforePublish"],
          maxMemoryMb: 16,
          timeoutMs: 50,
        }),
        TENANT_ALPHA_AUTH
      );

      const hookDenied = runtime.invokeHook(
        buildInvokeRequest({
          hookName: "onAssetUpload",
          idempotencyKey: "invoke-undeclared-hook-01",
        }),
        TENANT_ALPHA_AUTH
      );
      expect(hookDenied.ok).toBe(false);
      if (!hookDenied.ok) {
        expect(hookDenied.status).toBe(403);
        expect(hookDenied.errorCode).toBe("HOOK_NOT_DECLARED");
      }

      const memoryExceeded = runtime.invokeHook(
        buildInvokeRequest({
          idempotencyKey: "invoke-memory-guard-01",
          simulatedMemoryMb: 64,
        }),
        TENANT_ALPHA_AUTH
      );
      expect(memoryExceeded.ok).toBe(false);
      if (!memoryExceeded.ok) {
        expect(memoryExceeded.status).toBe(422);
        expect(memoryExceeded.errorCode).toBe("SANDBOX_MEMORY_LIMIT_EXCEEDED");
      }

      const timeoutExceeded = runtime.invokeHook(
        buildInvokeRequest({
          idempotencyKey: "invoke-timeout-guard-01",
          simulatedDurationMs: 120,
        }),
        TENANT_ALPHA_AUTH
      );
      expect(timeoutExceeded.ok).toBe(false);
      if (!timeoutExceeded.ok) {
        expect(timeoutExceeded.status).toBe(408);
        expect(timeoutExceeded.errorCode).toBe("SANDBOX_TIMEOUT_EXCEEDED");
      }
    });
  });

  describe("Cold-start SLA benchmark (< 20ms)", () => {
    it("executes 50 sandboxed hook cold starts well under the 20ms SLA", () => {
      const runtime = createSandboxedPluginRuntime();
      const installed = runtime.installPlugin(
        buildInstallRequest(),
        TENANT_ALPHA_AUTH
      );
      expect(installed.ok).toBe(true);
      if (!installed.ok) {
        return;
      }

      const samples: Array<number> = [];
      for (let i = 0; i < 50; i += 1) {
        const t0 = performance.now();
        const result = executeSandboxedHook(
          installed.data,
          buildInvokeRequest({
            idempotencyKey: `bench-coldstart-${String(i).padStart(4, "0")}`,
          })
        );
        const elapsed = performance.now() - t0;

        expect(result.ok).toBe(true);
        if (result.ok) {
          expect(result.data.slaMet).toBe(true);
          expect(result.data.coldStartMs).toBeLessThan(COLD_START_SLA_MS);
        }
        samples.push(elapsed);
      }

      const sorted = [...samples].sort((a, b) => a - b);
      const p99Index = Math.min(
        sorted.length - 1,
        Math.floor(sorted.length * 0.99)
      );
      const p99Ms = sorted[p99Index] ?? 0;
      expect(p99Ms).toBeLessThan(COLD_START_SLA_MS);
    });
  });

  describe("[SES-1] ReBAC tenant isolation & IDOR 403 denial", () => {
    it("blocks cross-tenant install, invoke, list, and get with 403 TENANT_ACCESS_DENIED", () => {
      const runtime = createSandboxedPluginRuntime();
      const installed = runtime.installPlugin(
        buildInstallRequest(),
        TENANT_ALPHA_AUTH
      );
      expect(installed.ok).toBe(true);

      const crossInstall = runtime.installPlugin(
        buildInstallRequest({ idempotencyKey: "cross-install-0001" }),
        TENANT_BETA_AUTH
      );
      expect(crossInstall.ok).toBe(false);
      if (!crossInstall.ok) {
        expect(crossInstall.status).toBe(403);
        expect(crossInstall.errorCode).toBe("TENANT_ACCESS_DENIED");
      }

      const crossInvoke = runtime.invokeHook(
        buildInvokeRequest({ idempotencyKey: "cross-invoke-0001" }),
        TENANT_BETA_AUTH
      );
      expect(crossInvoke.ok).toBe(false);
      if (!crossInvoke.ok) {
        expect(crossInvoke.status).toBe(403);
        expect(crossInvoke.errorCode).toBe("TENANT_ACCESS_DENIED");
      }

      const crossList = runtime.listInstalledExtensions(
        "tenant-alpha",
        TENANT_BETA_AUTH
      );
      expect(crossList.ok).toBe(false);
      if (!crossList.ok) {
        expect(crossList.status).toBe(403);
        expect(crossList.errorCode).toBe("TENANT_ACCESS_DENIED");
      }

      const crossGet = runtime.getInstalledExtension(
        "tenant-alpha",
        "seo-optimizer",
        TENANT_BETA_AUTH
      );
      expect(crossGet.ok).toBe(false);
      if (!crossGet.ok) {
        expect(crossGet.status).toBe(403);
        expect(crossGet.errorCode).toBe("TENANT_ACCESS_DENIED");
      }

      const delegatedAuth: AuthContext = {
        tenantId: "tenant-beta",
        actorId: "actor:ops-admin",
        allowedTenantIds: ["tenant-alpha"],
      };
      const delegatedList = runtime.listInstalledExtensions(
        "tenant-alpha",
        delegatedAuth
      );
      expect(delegatedList.ok).toBe(true);
      if (delegatedList.ok) {
        expect(delegatedList.data).toHaveLength(1);
      }
    });
  });

  describe("Idempotency replay & 409 conflict detection", () => {
    it("replays identical requests without duplicating events and returns 409 on payload mismatch", () => {
      const runtime = createSandboxedPluginRuntime();

      const firstInstall = runtime.installPlugin(
        buildInstallRequest({ idempotencyKey: "idem-install-1001" }),
        TENANT_ALPHA_AUTH
      );
      expect(firstInstall.ok).toBe(true);

      const replayInstall = runtime.installPlugin(
        buildInstallRequest({ idempotencyKey: "idem-install-1001" }),
        TENANT_ALPHA_AUTH
      );
      expect(replayInstall.ok).toBe(true);
      if (firstInstall.ok && replayInstall.ok) {
        expect(replayInstall.idempotentReplay).toBe(true);
        expect(replayInstall.data.extensionId).toBe(
          firstInstall.data.extensionId
        );
        expect(replayInstall.event).toBeNull();
      }

      const conflictInstall = runtime.installPlugin(
        buildInstallRequest({
          idempotencyKey: "idem-install-1001",
          version: "2.0.0",
        }),
        TENANT_ALPHA_AUTH
      );
      expect(conflictInstall.ok).toBe(false);
      if (!conflictInstall.ok) {
        expect(conflictInstall.status).toBe(409);
        expect(conflictInstall.errorCode).toBe("IDEMPOTENCY_CONFLICT");
      }

      const firstInvoke = runtime.invokeHook(
        buildInvokeRequest({ idempotencyKey: "idem-invoke-2001" }),
        TENANT_ALPHA_AUTH
      );
      expect(firstInvoke.ok).toBe(true);

      const replayInvoke = runtime.invokeHook(
        buildInvokeRequest({ idempotencyKey: "idem-invoke-2001" }),
        TENANT_ALPHA_AUTH
      );
      expect(replayInvoke.ok).toBe(true);
      if (firstInvoke.ok && replayInvoke.ok) {
        expect(replayInvoke.idempotentReplay).toBe(true);
        expect(replayInvoke.data.executionId).toBe(
          firstInvoke.data.executionId
        );
        expect(replayInvoke.event).toBeNull();
      }

      const conflictInvoke = runtime.invokeHook(
        buildInvokeRequest({
          idempotencyKey: "idem-invoke-2001",
          payload: { projectId: "proj-999", pageSlug: "/mutated" },
        }),
        TENANT_ALPHA_AUTH
      );
      expect(conflictInvoke.ok).toBe(false);
      if (!conflictInvoke.ok) {
        expect(conflictInvoke.status).toBe(409);
        expect(conflictInvoke.errorCode).toBe("IDEMPOTENCY_CONFLICT");
      }
    });
  });

  describe("[SES-2] Degraded fallback drill", () => {
    it("bypasses non-critical hooks with safe passthrough receipt when sandbox pool is unavailable", () => {
      const runtime = createSandboxedPluginRuntime();
      runtime.installPlugin(
        buildInstallRequest({ critical: false }),
        TENANT_ALPHA_AUTH
      );
      runtime.setSandboxPoolAvailable(false);

      const degradedRes = runtime.invokeHook(
        buildInvokeRequest({
          idempotencyKey: "invoke-degraded-0001",
          critical: false,
        }),
        TENANT_ALPHA_AUTH
      );

      expect(degradedRes.ok).toBe(true);
      if (degradedRes.ok) {
        expect(degradedRes.status).toBe(200);
        expect(degradedRes.data.status).toBe("DEGRADED_PASSTHROUGH");
        expect(degradedRes.data.degraded).toBe(true);
        expect(degradedRes.data.passthrough).toBe(true);
        expect(degradedRes.data.fallbackReason).toBe(
          "SANDBOX_WORKER_POOL_UNAVAILABLE"
        );
        expect(degradedRes.data.output).toEqual({
          projectId: "proj-101",
          pageSlug: "/pricing",
          title: "Pricing",
        });
      }
    });

    it("fails closed with 503 for critical hooks when sandbox pool is unavailable", () => {
      const runtime = createSandboxedPluginRuntime({
        sandboxPoolAvailable: false,
      });
      runtime.installPlugin(
        buildInstallRequest({
          pluginId: "billing-guard",
          critical: true,
        }),
        TENANT_ALPHA_AUTH
      );

      const criticalRes = runtime.invokeHook(
        buildInvokeRequest({
          pluginId: "billing-guard",
          idempotencyKey: "invoke-critical-0001",
          critical: true,
        }),
        TENANT_ALPHA_AUTH
      );

      expect(criticalRes.ok).toBe(false);
      if (!criticalRes.ok) {
        expect(criticalRes.status).toBe(503);
        expect(criticalRes.errorCode).toBe("SANDBOX_UNAVAILABLE_CRITICAL_HOOK");
      }
    });
  });

  describe("[SES-3] CloudEvents emission", () => {
    it("emits spec-compliant com.atelier.r05.sandboxed_plugin_marketplace_hook_runtime.v1 events", () => {
      const captured: Array<CloudEventEnvelope> = [];
      const runtime = createSandboxedPluginRuntime({
        onCloudEvent: (event) => {
          captured.push(event);
        },
      });

      runtime.installPlugin(buildInstallRequest(), TENANT_ALPHA_AUTH);
      runtime.invokeHook(buildInvokeRequest(), TENANT_ALPHA_AUTH);

      expect(captured).toHaveLength(2);
      expect(runtime.getEmittedEvents("tenant-alpha")).toHaveLength(2);

      const installEvent = captured[0];
      const invokeEvent = captured[1];

      expect(installEvent?.specversion).toBe("1.0");
      expect(installEvent?.type).toBe(PLUGIN_RUNTIME_CLOUD_EVENT_TYPE);
      expect(installEvent?.source).toBe(PLUGIN_RUNTIME_ROUTE);
      expect(installEvent?.subject).toBe("tenant-alpha/seo-optimizer");
      expect(installEvent?.data.entity).toBe(INSTALLED_EXTENSIONS_ENTITY);
      expect(installEvent?.data.action).toBe("install");
      expect(installEvent?.data.outcome).toBe("SUCCESS");

      expect(invokeEvent?.type).toBe(PLUGIN_RUNTIME_CLOUD_EVENT_TYPE);
      expect(invokeEvent?.data.action).toBe("invoke");
      expect(invokeEvent?.data.hookName).toBe("beforePublish");
      expect(invokeEvent?.data.outcome).toBe("SUCCESS");
      expect(invokeEvent?.data.coldStartMs).not.toBeNull();
    });
  });

  describe("Remix loader & action route contract", () => {
    it("handles install, invoke, degraded header, replay header, and loader listing via Web Request/Response", async () => {
      const runtime = createSandboxedPluginRuntime();
      const baseUrl = `https://studio.rjwebstudio.test${PLUGIN_RUNTIME_ROUTE}`;

      const installReq = new Request(baseUrl, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-tenant-id": "tenant-alpha",
          "x-actor-id": "actor:alice",
        },
        body: JSON.stringify(
          buildInstallRequest({ idempotencyKey: "route-install-0001" })
        ),
      });
      const installResp = await handlePluginRuntimeAction(installReq, runtime);
      expect(installResp.status).toBe(201);
      const installJson = (await installResp.json()) as {
        ok: boolean;
        data: { pluginId: string; entity: string };
        event: { type: string };
      };
      expect(installJson.ok).toBe(true);
      expect(installJson.data.pluginId).toBe("seo-optimizer");
      expect(installJson.data.entity).toBe(INSTALLED_EXTENSIONS_ENTITY);
      expect(installJson.event.type).toBe(PLUGIN_RUNTIME_CLOUD_EVENT_TYPE);

      const invokeReq = new Request(baseUrl, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-tenant-id": "tenant-alpha",
          "x-actor-id": "actor:alice",
          "x-sandbox-pool-status": "unavailable",
        },
        body: JSON.stringify(
          buildInvokeRequest({ idempotencyKey: "route-invoke-0001" })
        ),
      });
      const invokeResp = await handlePluginRuntimeAction(invokeReq, runtime);
      expect(invokeResp.status).toBe(200);
      expect(invokeResp.headers.get("x-sandbox-degraded")).toBe("true");
      const invokeJson = (await invokeResp.json()) as {
        ok: boolean;
        data: { degraded: boolean; fallbackReason: string | null };
      };
      expect(invokeJson.ok).toBe(true);
      expect(invokeJson.data.degraded).toBe(true);
      expect(invokeJson.data.fallbackReason).toBe(
        "SANDBOX_WORKER_POOL_UNAVAILABLE"
      );

      const replayReq = new Request(baseUrl, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-tenant-id": "tenant-alpha",
          "x-actor-id": "actor:alice",
        },
        body: JSON.stringify(
          buildInvokeRequest({ idempotencyKey: "route-invoke-0001" })
        ),
      });
      const replayResp = await handlePluginRuntimeAction(replayReq, runtime);
      expect(replayResp.status).toBe(200);
      expect(replayResp.headers.get("x-idempotent-replay")).toBe("true");

      const loaderReq = new Request(`${baseUrl}?tenantId=tenant-alpha`, {
        method: "GET",
        headers: {
          "x-tenant-id": "tenant-alpha",
          "x-actor-id": "actor:alice",
        },
      });
      const loaderResp = handlePluginRuntimeLoader(loaderReq, runtime);
      expect(loaderResp.status).toBe(200);
      const loaderJson = (await loaderResp.json()) as {
        ok: boolean;
        entity: string;
        data: ReadonlyArray<{ pluginId: string }>;
      };
      expect(loaderJson.ok).toBe(true);
      expect(loaderJson.entity).toBe(INSTALLED_EXTENSIONS_ENTITY);
      expect(loaderJson.data).toHaveLength(1);

      const idorLoaderReq = new Request(`${baseUrl}?tenantId=tenant-alpha`, {
        method: "GET",
        headers: {
          "x-tenant-id": "tenant-beta",
          "x-actor-id": "actor:bob",
        },
      });
      const idorLoaderResp = handlePluginRuntimeLoader(idorLoaderReq, runtime);
      expect(idorLoaderResp.status).toBe(403);
      const idorJson = (await idorLoaderResp.json()) as {
        ok: boolean;
        errorCode: string;
      };
      expect(idorJson.ok).toBe(false);
      expect(idorJson.errorCode).toBe("TENANT_ACCESS_DENIED");
    });
  });
});
