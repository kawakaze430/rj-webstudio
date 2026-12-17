import { describe, expect, it } from "vitest";
import {
  MCP_CONTRACT_ID,
  MCP_CONTRACT_OWNER,
  MCP_ENTITY_NAME,
  MCP_EVENT_TYPE,
  MCP_PROXY_SLA_MS,
  MCP_ROUTE_PATH,
  TypedMcpServerAdapter,
  createMcpRouteHandlers,
  handleMcpAction,
  handleMcpLoader,
  validateAgainstOwn20Schema,
} from "../index";
import type {
  JsonSchemaNode,
  McpCloudEvent,
  McpOperationResult,
} from "../index";

describe("R05-F12 Typed MCP Server & Tool-Schema Contract (OWN-20)", () => {
  describe("OWN-20 JSON-Schema parameter validator", () => {
    const toolSchema: JsonSchemaNode = {
      type: "object",
      required: ["projectId", "count", "enabled", "tags", "mode"],
      additionalProperties: false,
      properties: {
        projectId: {
          type: "string",
          minLength: 3,
          maxLength: 24,
          pattern: "^[a-z0-9_-]+$",
        },
        count: {
          type: "number",
          minimum: 1,
          maximum: 50,
        },
        enabled: {
          type: "boolean",
        },
        mode: {
          type: "string",
          enum: ["fast", "strict"],
        },
        tags: {
          type: "array",
          minItems: 1,
          maxItems: 3,
          items: {
            type: "string",
            minLength: 2,
          },
        },
        meta: {
          type: "object",
          additionalProperties: false,
          properties: {
            note: {
              type: "string",
              maxLength: 100,
            },
          },
        },
      },
    };

    it("accepts a valid payload conforming to all schema constraints", () => {
      const result = validateAgainstOwn20Schema(toolSchema, {
        projectId: "proj_01",
        count: 10,
        enabled: true,
        mode: "strict",
        tags: ["ui", "mcp"],
        meta: { note: "ok" },
      });

      expect(result.valid).toBe(true);
      expect(result.errors).toHaveLength(0);
    });

    it("rejects missing required fields, type mismatches, enum/min/max/pattern violations, and additionalProperties", () => {
      const result = validateAgainstOwn20Schema(toolSchema, {
        projectId: "BAD ID!",
        count: 99,
        enabled: "yes",
        mode: "invalid_mode",
        tags: [],
        unknownExtra: 123,
      });

      expect(result.valid).toBe(false);
      const codes = result.errors.map((err) => err.code);
      expect(codes).toContain("PATTERN_MISMATCH");
      expect(codes).toContain("MAXIMUM");
      expect(codes).toContain("TYPE_MISMATCH");
      expect(codes).toContain("ENUM_MISMATCH");
      expect(codes).toContain("MIN_ITEMS");
      expect(codes).toContain("ADDITIONAL_PROPERTY");
    });

    it("rejects missing required properties", () => {
      const result = validateAgainstOwn20Schema(toolSchema, {
        projectId: "proj_02",
      });

      expect(result.valid).toBe(false);
      const requiredErrors = result.errors.filter(
        (err) => err.code === "REQUIRED_PROPERTY"
      );
      expect(requiredErrors.length).toBe(4);
    });
  });

  describe("R22 capability token verification", () => {
    it("enforces signature, expiry, actor, tool scope, and tenant scope", () => {
      let nowMs = 1_700_000_000_000;
      const adapter = new TypedMcpServerAdapter({
        signingSecret: "test-r22-secret",
        clock: () => nowMs,
      });

      const validToken = adapter.issueCapabilityToken({
        tenantId: "tenant-alpha",
        actorId: "agent-1",
        toolNames: ["webstudio.project.inspect"],
        ttlMs: 60_000,
      });

      const okRes = adapter.invokeTool({
        tenantId: "tenant-alpha",
        actorId: "agent-1",
        toolName: "webstudio.project.inspect",
        params: { projectId: "proj_alpha" },
        capabilityToken: validToken,
      });
      expect(okRes.ok).toBe(true);
      expect(okRes.status).toBe(200);

      const missingRes = adapter.invokeTool({
        tenantId: "tenant-alpha",
        actorId: "agent-1",
        toolName: "webstudio.project.inspect",
        params: { projectId: "proj_alpha" },
      });
      expect(missingRes.status).toBe(401);
      expect(missingRes.error?.code).toBe("CAPABILITY_TOKEN_MISSING");

      const tamperedRes = adapter.invokeTool({
        tenantId: "tenant-alpha",
        actorId: "agent-1",
        toolName: "webstudio.project.inspect",
        params: { projectId: "proj_alpha" },
        capabilityToken: {
          payload: validToken.payload,
          signature: "0".repeat(64),
        },
      });
      expect(tamperedRes.status).toBe(401);
      expect(tamperedRes.error?.code).toBe("CAPABILITY_TOKEN_INVALID");

      const wrongActorRes = adapter.invokeTool({
        tenantId: "tenant-alpha",
        actorId: "agent-2",
        toolName: "webstudio.project.inspect",
        params: { projectId: "proj_alpha" },
        capabilityToken: validToken,
      });
      expect(wrongActorRes.status).toBe(403);
      expect(wrongActorRes.error?.code).toBe("CAPABILITY_ACTOR_MISMATCH");

      const wrongToolRes = adapter.invokeTool({
        tenantId: "tenant-alpha",
        actorId: "agent-1",
        toolName: "webstudio.site.publish",
        params: { projectId: "proj_alpha", environment: "staging" },
        capabilityToken: validToken,
      });
      expect(wrongToolRes.status).toBe(403);
      expect(wrongToolRes.error?.code).toBe("CAPABILITY_TOOL_DENIED");

      nowMs += 61_000;
      const expiredRes = adapter.invokeTool({
        tenantId: "tenant-alpha",
        actorId: "agent-1",
        toolName: "webstudio.project.inspect",
        params: { projectId: "proj_alpha" },
        capabilityToken: validToken,
      });
      expect(expiredRes.status).toBe(401);
      expect(expiredRes.error?.code).toBe("CAPABILITY_TOKEN_EXPIRED");
    });
  });

  describe("HITL approval state machine", () => {
    it("transitions sensitive mutating tool through pending_approval -> approved -> executed with audit trail", () => {
      const adapter = new TypedMcpServerAdapter({
        signingSecret: "hitl-secret",
      });
      const token = adapter.issueCapabilityToken({
        tenantId: "tenant-1",
        actorId: "agent-deploy",
        toolNames: ["webstudio.site.publish"],
      });

      const pendingRes = adapter.invokeTool({
        tenantId: "tenant-1",
        actorId: "agent-deploy",
        toolName: "webstudio.site.publish",
        params: {
          projectId: "site_main",
          environment: "production",
          tags: ["v1"],
        },
        capabilityToken: token,
      });

      expect(pendingRes.ok).toBe(true);
      expect(pendingRes.status).toBe(202);
      expect(pendingRes.invocation?.status).toBe("pending_approval");
      const invocationId = pendingRes.invocation?.invocationId ?? "";

      const prematureExec = adapter.executeApprovedInvocation({
        tenantId: "tenant-1",
        invocationId,
        actorId: "agent-deploy",
      });
      expect(prematureExec.ok).toBe(false);
      expect(prematureExec.status).toBe(409);
      expect(prematureExec.error?.code).toBe("INVALID_HITL_TRANSITION");

      const approveRes = adapter.approveInvocation({
        tenantId: "tenant-1",
        invocationId,
        approverId: "human-reviewer-1",
        reason: "Verified release notes",
      });
      expect(approveRes.ok).toBe(true);
      expect(approveRes.status).toBe(200);
      expect(approveRes.invocation?.status).toBe("approved");

      const execRes = adapter.executeApprovedInvocation({
        tenantId: "tenant-1",
        invocationId,
        actorId: "agent-deploy",
      });
      expect(execRes.ok).toBe(true);
      expect(execRes.status).toBe(200);
      expect(execRes.invocation?.status).toBe("executed");
      expect(execRes.invocation?.result?.published).toBe(true);
      expect(execRes.invocation?.auditTrail).toHaveLength(3);
      expect(execRes.invocation?.auditTrail[1]?.actorId).toBe(
        "human-reviewer-1"
      );
      expect(execRes.invocation?.auditTrail[1]?.reason).toBe(
        "Verified release notes"
      );
    });

    it("transitions pending_approval -> rejected and blocks further execution", () => {
      const adapter = new TypedMcpServerAdapter({
        signingSecret: "hitl-secret",
      });
      const token = adapter.issueCapabilityToken({
        tenantId: "tenant-1",
        actorId: "agent-deploy",
        toolNames: ["webstudio.site.publish"],
      });

      const pendingRes = adapter.invokeTool({
        tenantId: "tenant-1",
        actorId: "agent-deploy",
        toolName: "webstudio.site.publish",
        params: { projectId: "site_main", environment: "production" },
        capabilityToken: token,
      });
      const invocationId = pendingRes.invocation?.invocationId ?? "";

      const rejectRes = adapter.rejectInvocation({
        tenantId: "tenant-1",
        invocationId,
        approverId: "human-reviewer-2",
        reason: "Freeze window active",
      });
      expect(rejectRes.ok).toBe(true);
      expect(rejectRes.invocation?.status).toBe("rejected");

      const execAfterReject = adapter.executeApprovedInvocation({
        tenantId: "tenant-1",
        invocationId,
        actorId: "agent-deploy",
      });
      expect(execAfterReject.ok).toBe(false);
      expect(execAfterReject.status).toBe(409);
    });
  });

  describe("[SES-1] ReBAC tenant isolation & IDOR 403 denial", () => {
    it("denies cross-tenant read, HITL decision, execution, and capability token reuse with 403 TENANT_ACCESS_DENIED", () => {
      const adapter = new TypedMcpServerAdapter({
        signingSecret: "rebac-secret",
      });
      const tenantAToken = adapter.issueCapabilityToken({
        tenantId: "tenant-a",
        actorId: "agent-a",
        toolNames: ["*"],
      });

      const crossTenantInvoke = adapter.invokeTool({
        tenantId: "tenant-b",
        actorId: "agent-a",
        toolName: "webstudio.project.inspect",
        params: { projectId: "proj_b" },
        capabilityToken: tenantAToken,
      });
      expect(crossTenantInvoke.status).toBe(403);
      expect(crossTenantInvoke.error?.code).toBe("TENANT_ACCESS_DENIED");

      const created = adapter.invokeTool({
        tenantId: "tenant-a",
        actorId: "agent-a",
        toolName: "webstudio.site.publish",
        params: { projectId: "proj_a", environment: "staging" },
        capabilityToken: tenantAToken,
      });
      const invocationId = created.invocation?.invocationId ?? "";

      const idorRead = adapter.getInvocation("tenant-b", invocationId);
      expect(idorRead.status).toBe(403);
      expect(idorRead.error?.code).toBe("TENANT_ACCESS_DENIED");

      const idorApprove = adapter.approveInvocation({
        tenantId: "tenant-b",
        invocationId,
        approverId: "attacker-b",
      });
      expect(idorApprove.status).toBe(403);
      expect(idorApprove.error?.code).toBe("TENANT_ACCESS_DENIED");

      const idorReject = adapter.rejectInvocation({
        tenantId: "tenant-b",
        invocationId,
        approverId: "attacker-b",
      });
      expect(idorReject.status).toBe(403);
      expect(idorReject.error?.code).toBe("TENANT_ACCESS_DENIED");

      const idorExec = adapter.executeApprovedInvocation({
        tenantId: "tenant-b",
        invocationId,
        actorId: "attacker-b",
      });
      expect(idorExec.status).toBe(403);
      expect(idorExec.error?.code).toBe("TENANT_ACCESS_DENIED");

      expect(adapter.listInvocations("tenant-b")).toHaveLength(0);
      expect(adapter.listInvocations("tenant-a")).toHaveLength(1);
    });
  });

  describe("Idempotency replay & 409 conflict detection", () => {
    it("replays identical payloads and returns 409 IDEMPOTENCY_CONFLICT on payload mismatch", () => {
      const adapter = new TypedMcpServerAdapter({
        signingSecret: "idem-secret",
      });
      const token = adapter.issueCapabilityToken({
        tenantId: "tenant-idem",
        actorId: "agent-1",
        toolNames: ["webstudio.project.inspect"],
      });

      const first = adapter.invokeTool({
        tenantId: "tenant-idem",
        actorId: "agent-1",
        toolName: "webstudio.project.inspect",
        params: { projectId: "proj_1", format: "summary" },
        capabilityToken: token,
        idempotencyKey: "key-123",
      });
      expect(first.ok).toBe(true);
      expect(first.idempotentReplay).toBeUndefined();

      const replay = adapter.invokeTool({
        tenantId: "tenant-idem",
        actorId: "agent-1",
        toolName: "webstudio.project.inspect",
        params: { format: "summary", projectId: "proj_1" },
        capabilityToken: token,
        idempotencyKey: "key-123",
      });
      expect(replay.ok).toBe(true);
      expect(replay.idempotentReplay).toBe(true);
      expect(replay.invocation?.invocationId).toBe(
        first.invocation?.invocationId
      );

      const conflict = adapter.invokeTool({
        tenantId: "tenant-idem",
        actorId: "agent-1",
        toolName: "webstudio.project.inspect",
        params: { projectId: "proj_different", format: "full" },
        capabilityToken: token,
        idempotencyKey: "key-123",
      });
      expect(conflict.ok).toBe(false);
      expect(conflict.status).toBe(409);
      expect(conflict.error?.code).toBe("IDEMPOTENCY_CONFLICT");
    });
  });

  describe("[SES-2] Degraded fallback drill", () => {
    it("executes read-only safe tools locally with degraded=true and blocks or queues mutating tools safely", () => {
      const adapter = new TypedMcpServerAdapter({
        signingSecret: "degraded-secret",
        upstreamAvailable: false,
      });
      const token = adapter.issueCapabilityToken({
        tenantId: "tenant-deg",
        actorId: "agent-deg",
        toolNames: ["*"],
      });

      const readRes = adapter.invokeTool({
        tenantId: "tenant-deg",
        actorId: "agent-deg",
        toolName: "webstudio.project.inspect",
        params: { projectId: "proj_deg" },
        capabilityToken: token,
      });
      expect(readRes.ok).toBe(true);
      expect(readRes.status).toBe(200);
      expect(readRes.degraded).toBe(true);
      expect(readRes.invocation?.result?.source).toBe("local-degraded-cache");

      const blockedMutation = adapter.invokeTool({
        tenantId: "tenant-deg",
        actorId: "agent-deg",
        toolName: "webstudio.site.publish",
        params: { projectId: "proj_deg", environment: "staging" },
        capabilityToken: token,
      });
      expect(blockedMutation.ok).toBe(false);
      expect(blockedMutation.status).toBe(503);
      expect(blockedMutation.degraded).toBe(true);
      expect(blockedMutation.error?.code).toBe(
        "UPSTREAM_UNAVAILABLE_MUTATION_BLOCKED"
      );

      const queuedMutation = adapter.invokeTool({
        tenantId: "tenant-deg",
        actorId: "agent-deg",
        toolName: "webstudio.site.publish",
        params: { projectId: "proj_deg", environment: "staging" },
        capabilityToken: token,
        queueOnDegraded: true,
      });
      expect(queuedMutation.ok).toBe(true);
      expect(queuedMutation.status).toBe(202);
      expect(queuedMutation.degraded).toBe(true);
      expect(queuedMutation.invocation?.status).toBe("queued");
    });
  });

  describe("[SES-3] CloudEvents emission", () => {
    it("emits spec-compliant CloudEvents with com.atelier.r05.typed_mcp_server_tool_schema_contract.v1", () => {
      const emitted: McpCloudEvent[] = [];
      const adapter = new TypedMcpServerAdapter({
        signingSecret: "event-secret",
        onEvent: (evt) => {
          emitted.push(evt);
        },
      });
      const token = adapter.issueCapabilityToken({
        tenantId: "tenant-evt",
        actorId: "agent-evt",
        toolNames: ["webstudio.project.inspect"],
      });

      const res = adapter.invokeTool({
        tenantId: "tenant-evt",
        actorId: "agent-evt",
        toolName: "webstudio.project.inspect",
        params: { projectId: "proj_evt" },
        capabilityToken: token,
      });

      expect(res.ok).toBe(true);
      expect(emitted).toHaveLength(1);
      const evt = emitted[0];
      expect(evt?.specversion).toBe("1.0");
      expect(evt?.type).toBe(MCP_EVENT_TYPE);
      expect(evt?.source).toBe(MCP_ROUTE_PATH);
      expect(evt?.data.entity).toBe(MCP_ENTITY_NAME);
      expect(evt?.data.contract).toBe(MCP_CONTRACT_ID);
      expect(evt?.data.owner).toBe(MCP_CONTRACT_OWNER);
      expect(evt?.data.tenantId).toBe("tenant-evt");
      expect(adapter.listEvents("tenant-evt")).toHaveLength(1);
      expect(adapter.listEvents("other-tenant")).toHaveLength(0);
    });
  });

  describe("SLA benchmark (< 8ms MCP policy proxy overhead)", () => {
    it("maintains average and p95 policy proxy overhead strictly below 8ms", () => {
      const adapter = new TypedMcpServerAdapter({
        signingSecret: "sla-secret",
      });
      const token = adapter.issueCapabilityToken({
        tenantId: "tenant-sla",
        actorId: "agent-sla",
        toolNames: ["webstudio.project.inspect"],
      });

      const samples: number[] = [];
      const iterations = 100;
      for (let i = 0; i < iterations; i += 1) {
        const res = adapter.invokeTool({
          tenantId: "tenant-sla",
          actorId: "agent-sla",
          toolName: "webstudio.project.inspect",
          params: { projectId: `proj_${String(i)}`, maxDepth: 2 },
          capabilityToken: token,
        });
        expect(res.ok).toBe(true);
        samples.push(res.proxyOverheadMs);
      }

      const sorted = [...samples].sort((a, b) => a - b);
      const p95 = sorted[Math.floor(iterations * 0.95)] ?? 0;
      const avg = samples.reduce((sum, val) => sum + val, 0) / iterations;

      expect(avg).toBeLessThan(MCP_PROXY_SLA_MS);
      expect(p95).toBeLessThan(MCP_PROXY_SLA_MS);
    });
  });

  describe("Remix loader / action HTTP route contract", () => {
    it("handles GET loader and POST action flows including HITL and IDOR 403", async () => {
      const adapter = new TypedMcpServerAdapter({
        signingSecret: "route-secret",
      });
      const { handleLoader, handleAction } = createMcpRouteHandlers(adapter);
      const token = adapter.issueCapabilityToken({
        tenantId: "tenant-http",
        actorId: "agent-http",
        toolNames: ["*"],
      });

      const toolsResp = await handleLoader(
        new Request(`https://app.local${MCP_ROUTE_PATH}?view=tools`, {
          headers: { "x-tenant-id": "tenant-http" },
        })
      );
      expect(toolsResp.status).toBe(200);
      const toolsJson = (await toolsResp.json()) as {
        contract: string;
        owner: string;
        tools: unknown[];
      };
      expect(toolsJson.contract).toBe(MCP_CONTRACT_ID);
      expect(toolsJson.owner).toBe(MCP_CONTRACT_OWNER);
      expect(toolsJson.tools.length).toBeGreaterThanOrEqual(2);

      const mismatchResp = await handleAction(
        new Request(`https://app.local${MCP_ROUTE_PATH}`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-tenant-id": "tenant-http",
          },
          body: JSON.stringify({
            tenantId: "tenant-other",
            actorId: "agent-http",
            toolName: "webstudio.project.inspect",
            params: { projectId: "proj_1" },
          }),
        })
      );
      expect(mismatchResp.status).toBe(403);

      const invokeResp = await handleAction(
        new Request(`https://app.local${MCP_ROUTE_PATH}`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-tenant-id": "tenant-http",
            "idempotency-key": "http-idem-1",
          },
          body: JSON.stringify({
            operation: "invoke",
            tenantId: "tenant-http",
            actorId: "agent-http",
            toolName: "webstudio.site.publish",
            params: { projectId: "proj_http", environment: "staging" },
            capabilityToken: token,
          }),
        })
      );
      expect(invokeResp.status).toBe(202);
      const invokeBody = (await invokeResp.json()) as McpOperationResult;
      const invocationId = invokeBody.invocation?.invocationId ?? "";

      const approveResp = await handleAction(
        new Request(`https://app.local${MCP_ROUTE_PATH}`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-tenant-id": "tenant-http",
          },
          body: JSON.stringify({
            operation: "approve",
            invocationId,
            approverId: "human-ops",
            reason: "LGTM",
          }),
        })
      );
      expect(approveResp.status).toBe(200);

      const execResp = await handleAction(
        new Request(`https://app.local${MCP_ROUTE_PATH}`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-tenant-id": "tenant-http",
          },
          body: JSON.stringify({
            operation: "execute_approved",
            invocationId,
            actorId: "agent-http",
          }),
        })
      );
      expect(execResp.status).toBe(200);
      const execBody = (await execResp.json()) as McpOperationResult;
      expect(execBody.invocation?.status).toBe("executed");

      const idorGetResp = await handleLoader(
        new Request(
          `https://app.local${MCP_ROUTE_PATH}?invocationId=${encodeURIComponent(invocationId)}`,
          {
            headers: { "x-tenant-id": "tenant-intruder" },
          }
        )
      );
      expect(idorGetResp.status).toBe(403);

      const defaultLoaderResp = await handleMcpLoader(
        new Request(`https://app.local${MCP_ROUTE_PATH}?view=tools`, {
          headers: { "x-tenant-id": "tenant-default" },
        })
      );
      expect(defaultLoaderResp.status).toBe(200);

      const defaultActionResp = await handleMcpAction(
        new Request(`https://app.local${MCP_ROUTE_PATH}`, {
          method: "GET",
        })
      );
      expect(defaultActionResp.status).toBe(405);
    });
  });
});
