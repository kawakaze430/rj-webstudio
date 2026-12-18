import { describe, expect, it } from "vitest";
import {
  CIRCUIT_STATE,
  INCIDENT_STATUS,
  OWN19_CONTRACT,
  OWN19_ERROR_CODES,
  OWN19_EVENT_TYPE,
  OWN19_INCIDENT_ENTITY,
  REBAC_CONSISTENCY_MODE,
  REBAC_WRITE_OPERATION,
  R22AuthzedRebacTenantIsolationAdapter,
  handleRebacHttpRequest,
  verifyAuditChecksum,
} from "../index.js";
import type {
  CheckPermissionRequest,
  CloudEventEnvelope,
  R22CheckTransportResult,
  R22RebacTransport,
  R22WriteTransportResult,
  StructuredLogEntry,
  WriteRelationshipsRequest,
} from "../index.js";

interface StubTransportControl {
  shouldFailCheck: boolean;
  shouldFailWrite: boolean;
  checkCalls: number;
  writeCalls: number;
  nextAllowed: boolean;
  zedVersion: number;
}

const createStubTransport = (): {
  readonly transport: R22RebacTransport;
  readonly control: StubTransportControl;
} => {
  const control: StubTransportControl = {
    shouldFailCheck: false,
    shouldFailWrite: false,
    checkCalls: 0,
    writeCalls: 0,
    nextAllowed: true,
    zedVersion: 100,
  };

  const transport: R22RebacTransport = {
    checkPermission: async (
      _request: CheckPermissionRequest
    ): Promise<R22CheckTransportResult> => {
      control.checkCalls += 1;
      if (control.shouldFailCheck) {
        throw new Error("R22 Authzed gRPC UNAVAILABLE");
      }
      return {
        allowed: control.nextAllowed,
        zedToken: `zed_v${control.zedVersion}`,
      };
    },
    writeRelationships: async (
      request: WriteRelationshipsRequest
    ): Promise<R22WriteTransportResult> => {
      control.writeCalls += 1;
      if (control.shouldFailWrite) {
        throw new Error("R22 Authzed write stream timeout");
      }
      control.zedVersion += 1;
      return {
        zedToken: `zed_v${control.zedVersion}`,
        appliedCount: request.updates.length,
      };
    },
    healthCheck: async (): Promise<boolean> => {
      return !control.shouldFailCheck && !control.shouldFailWrite;
    },
  };

  return { transport, control };
};

const createAdapterHarness = (overrides?: {
  readonly rateLimitCapacity?: number;
  readonly rateLimitInitialRefillPerSec?: number;
  readonly maxRetries?: number;
}) => {
  let nowMs = 1_760_000_000_000;
  const logs: StructuredLogEntry[] = [];
  const events: CloudEventEnvelope[] = [];
  const { transport, control } = createStubTransport();

  const adapter = new R22AuthzedRebacTenantIsolationAdapter({
    transport,
    clock: () => nowMs,
    sleep: async () => {
      // Deterministic zero-wait sleep for unit tests
    },
    random: () => 0.25,
    logger: (entry) => {
      logs.push(entry);
    },
    maxRetries: overrides?.maxRetries ?? 3,
    rateLimitCapacity: overrides?.rateLimitCapacity ?? 100,
    rateLimitInitialRefillPerSec: overrides?.rateLimitInitialRefillPerSec ?? 50,
    localRbacBindings: [
      {
        tenantId: "tenant-alpha",
        subjectType: "user",
        subjectId: "usr-1",
        resourceType: "project",
        resourceId: "proj-1",
        allowedReadPermissions: ["read", "view"],
      },
    ],
  });

  adapter.subscribeEvents((evt) => {
    events.push(evt);
  });

  const advanceMs = (deltaMs: number): void => {
    nowMs += deltaMs;
  };

  return { adapter, control, logs, events, advanceMs };
};

describe("R05-F09 R22AuthzedRebacTenantIsolationAdapter (OWN-19)", () => {
  it("validates contracts.auth.rebac.grpc.v1 schema strictly", async () => {
    const { adapter } = createAdapterHarness();

    const invalidContract = await adapter.checkPermission({
      contract: "contracts.wrong.v0",
      tenantId: "tenant-alpha",
      subject: { type: "user", id: "usr-1" },
      resource: { type: "project", id: "proj-1", tenantId: "tenant-alpha" },
      permission: "read",
    });

    expect(invalidContract.ok).toBe(false);
    if (!invalidContract.ok) {
      expect(invalidContract.error.code).toBe(
        OWN19_ERROR_CODES.INVALID_CONTRACT_PAYLOAD
      );
      expect(invalidContract.error.httpStatus).toBe(400);
      expect(invalidContract.error.contract).toBe(OWN19_CONTRACT);
    }

    const invalidWrite = await adapter.writeRelationships({
      contract: OWN19_CONTRACT,
      tenantId: "tenant-alpha",
      idempotencyKey: "idem-empty",
      updates: [],
    });
    expect(invalidWrite.ok).toBe(false);
    if (!invalidWrite.ok) {
      expect(invalidWrite.error.code).toBe(
        OWN19_ERROR_CODES.INVALID_CONTRACT_PAYLOAD
      );
    }
  });

  it("enforces ZedToken consistency and 60-second bounded read cache", async () => {
    const { adapter, control, advanceMs } = createAdapterHarness();

    const baseReq: CheckPermissionRequest = {
      contract: OWN19_CONTRACT,
      tenantId: "tenant-alpha",
      actorTenantId: "tenant-alpha",
      subject: { type: "user", id: "usr-1" },
      resource: { type: "project", id: "proj-1", tenantId: "tenant-alpha" },
      permission: "read",
      consistencyMode: REBAC_CONSISTENCY_MODE.MINIMIZE_LATENCY,
    };

    const first = await adapter.checkPermission(baseReq);
    expect(first.ok).toBe(true);
    if (first.ok) {
      expect(first.data.source).toBe("R22_AUTHZED");
      expect(first.data.zedToken).toBe("zed_v100");
    }
    expect(control.checkCalls).toBe(1);

    // Cache hit within 60s window
    advanceMs(30_000);
    const second = await adapter.checkPermission(baseReq);
    expect(second.ok).toBe(true);
    if (second.ok) {
      expect(second.data.source).toBe("ZEDTOKEN_READ_CACHE");
      expect(second.data.allowed).toBe(true);
    }
    expect(control.checkCalls).toBe(1);

    // AT_LEAST_AS_FRESH with newer ZedToken bypasses stale cache
    control.zedVersion = 105;
    const fresher = await adapter.checkPermission({
      ...baseReq,
      consistencyMode: REBAC_CONSISTENCY_MODE.AT_LEAST_AS_FRESH,
      zedToken: "zed_v105",
    });
    expect(fresher.ok).toBe(true);
    if (fresher.ok) {
      expect(fresher.data.source).toBe("R22_AUTHZED");
      expect(fresher.data.zedToken).toBe("zed_v105");
    }
    expect(control.checkCalls).toBe(2);

    // Expires after 60s
    advanceMs(61_000);
    const expired = await adapter.checkPermission(baseReq);
    expect(expired.ok).toBe(true);
    if (expired.ok) {
      expect(expired.data.source).toBe("R22_AUTHZED");
    }
    expect(control.checkCalls).toBe(3);
  });

  it("fails closed on writes when R22 degrades while serving <500ms standalone local RBAC read fallback", async () => {
    const { adapter, control } = createAdapterHarness();
    control.shouldFailCheck = true;
    control.shouldFailWrite = true;

    // Read falls back deterministically in < 500ms
    const readResult = await adapter.checkPermission({
      contract: OWN19_CONTRACT,
      tenantId: "tenant-alpha",
      actorTenantId: "tenant-alpha",
      subject: { type: "user", id: "usr-1" },
      resource: { type: "project", id: "proj-1", tenantId: "tenant-alpha" },
      permission: "read",
    });

    expect(readResult.ok).toBe(true);
    if (readResult.ok) {
      expect(readResult.data.fallbackUsed).toBe(true);
      expect(readResult.data.source).toBe("LOCAL_RBAC_FALLBACK");
      expect(readResult.data.allowed).toBe(true);
      expect(readResult.data.latencyMs).toBeLessThan(500);
    }

    // Unbound subject is denied deterministically by local RBAC fallback
    const deniedRead = await adapter.checkPermission({
      contract: OWN19_CONTRACT,
      tenantId: "tenant-alpha",
      actorTenantId: "tenant-alpha",
      subject: { type: "user", id: "usr-unknown" },
      resource: { type: "project", id: "proj-1", tenantId: "tenant-alpha" },
      permission: "read",
    });
    expect(deniedRead.ok).toBe(true);
    if (deniedRead.ok) {
      expect(deniedRead.data.fallbackUsed).toBe(true);
      expect(deniedRead.data.allowed).toBe(false);
    }

    // Write MUST fail closed and enqueue checksummed reliability incident
    const writeResult = await adapter.writeRelationships({
      contract: OWN19_CONTRACT,
      tenantId: "tenant-alpha",
      actorTenantId: "tenant-alpha",
      idempotencyKey: "write-fail-closed-1",
      updates: [
        {
          operation: REBAC_WRITE_OPERATION.TOUCH,
          resource: { type: "project", id: "proj-1", tenantId: "tenant-alpha" },
          relation: "editor",
          subject: { type: "user", id: "usr-2" },
        },
      ],
    });

    expect(writeResult.ok).toBe(false);
    if (!writeResult.ok) {
      expect(writeResult.error.httpStatus).toBe(503);
      expect(writeResult.error.code).toBe(
        OWN19_ERROR_CODES.PROVIDER_UNAVAILABLE
      );
      expect(writeResult.error.failClosed).toBe(true);
      expect(writeResult.error.incidentId).toBeDefined();
    }

    const incidents = adapter.getTenantIncidents("tenant-alpha");
    expect(incidents.length).toBe(1);
    const incident = incidents[0];
    expect(incident).toBeDefined();
    if (incident) {
      expect(incident.status).toBe(INCIDENT_STATUS.PENDING);
      expect(verifyAuditChecksum(incident)).toBe(true);
    }
  });

  it("opens sliding-window circuit breaker after 5 failures in 30s and returns OWN19_PROVIDER_UNAVAILABLE", async () => {
    const { adapter, control, advanceMs } = createAdapterHarness({
      maxRetries: 1,
    });
    control.shouldFailWrite = true;

    for (let i = 1; i <= 5; i += 1) {
      const res = await adapter.writeRelationships({
        contract: OWN19_CONTRACT,
        tenantId: "tenant-alpha",
        idempotencyKey: `cb-key-${i}`,
        updates: [
          {
            operation: REBAC_WRITE_OPERATION.CREATE,
            resource: {
              type: "project",
              id: "proj-1",
              tenantId: "tenant-alpha",
            },
            relation: "viewer",
            subject: { type: "user", id: `usr-${i}` },
          },
        ],
      });
      expect(res.ok).toBe(false);
    }

    expect(adapter.getHealthSnapshot("tenant-alpha").circuitState).toBe(
      CIRCUIT_STATE.OPEN
    );

    const callsBeforeOpenAttempt = control.writeCalls;
    const blocked = await adapter.writeRelationships({
      contract: OWN19_CONTRACT,
      tenantId: "tenant-alpha",
      idempotencyKey: "cb-key-6",
      updates: [
        {
          operation: REBAC_WRITE_OPERATION.CREATE,
          resource: { type: "project", id: "proj-1", tenantId: "tenant-alpha" },
          relation: "viewer",
          subject: { type: "user", id: "usr-6" },
        },
      ],
    });

    expect(blocked.ok).toBe(false);
    if (!blocked.ok) {
      expect(blocked.error.code).toBe(OWN19_ERROR_CODES.PROVIDER_UNAVAILABLE);
      expect(blocked.error.httpStatus).toBe(503);
    }
    // Circuit is OPEN so transport was not invoked
    expect(control.writeCalls).toBe(callsBeforeOpenAttempt);

    // After 30s cooldown, circuit transitions to HALF_OPEN and closes on success
    advanceMs(30_000);
    expect(adapter.getHealthSnapshot("tenant-alpha").circuitState).toBe(
      CIRCUIT_STATE.HALF_OPEN
    );
    control.shouldFailWrite = false;
    const recovered = await adapter.writeRelationships({
      contract: OWN19_CONTRACT,
      tenantId: "tenant-alpha",
      idempotencyKey: "cb-key-recovered",
      updates: [
        {
          operation: REBAC_WRITE_OPERATION.TOUCH,
          resource: { type: "project", id: "proj-1", tenantId: "tenant-alpha" },
          relation: "viewer",
          subject: { type: "user", id: "usr-7" },
        },
      ],
    });
    expect(recovered.ok).toBe(true);
    expect(adapter.getHealthSnapshot("tenant-alpha").circuitState).toBe(
      CIRCUIT_STATE.CLOSED
    );
  });

  it("enforces adaptive token-bucket rate limiting with HTTP 429", async () => {
    const { adapter } = createAdapterHarness({
      rateLimitCapacity: 2,
      rateLimitInitialRefillPerSec: 1,
    });

    const req: CheckPermissionRequest = {
      contract: OWN19_CONTRACT,
      tenantId: "tenant-rl",
      subject: { type: "user", id: "usr-1" },
      resource: { type: "project", id: "proj-1", tenantId: "tenant-rl" },
      permission: "read",
      consistencyMode: REBAC_CONSISTENCY_MODE.FULLY_CONSISTENT,
    };

    const r1 = await adapter.checkPermission(req);
    const r2 = await adapter.checkPermission(req);
    const r3 = await adapter.checkPermission(req);

    expect(r1.ok).toBe(true);
    expect(r2.ok).toBe(true);
    expect(r3.ok).toBe(false);
    if (!r3.ok) {
      expect(r3.error.httpStatus).toBe(429);
      expect(r3.error.code).toBe(OWN19_ERROR_CODES.RATE_LIMITED);
      expect(r3.error.retryAfterMs).toBeGreaterThan(0);
    }
  });

  it("replays pending reliability incidents transactionally with chained SHA-256 checksums", async () => {
    const { adapter, control, advanceMs } = createAdapterHarness({
      maxRetries: 1,
    });
    control.shouldFailWrite = true;

    const failedWrite = await adapter.writeRelationships({
      contract: OWN19_CONTRACT,
      tenantId: "tenant-alpha",
      actorTenantId: "tenant-alpha",
      idempotencyKey: "outbox-replay-1",
      updates: [
        {
          operation: REBAC_WRITE_OPERATION.TOUCH,
          resource: { type: "project", id: "proj-9", tenantId: "tenant-alpha" },
          relation: "owner",
          subject: { type: "user", id: "usr-9" },
        },
      ],
    });
    expect(failedWrite.ok).toBe(false);

    const beforeIncidents = adapter.getTenantIncidents("tenant-alpha");
    expect(beforeIncidents.length).toBe(1);
    const initialChecksum = beforeIncidents[0]?.audit_checksum ?? "";

    // Provider recovers; replay pending incidents
    control.shouldFailWrite = false;
    advanceMs(1000);
    const replay = await adapter.replayPendingIncidents(
      "tenant-alpha",
      "tenant-alpha"
    );

    expect(replay.ok).toBe(true);
    if (replay.ok) {
      expect(replay.data.entity).toBe(OWN19_INCIDENT_ENTITY);
      expect(replay.data.replayedCount).toBe(1);
      expect(replay.data.failedCount).toBe(0);
      expect(replay.data.incidents[0]?.status).toBe(INCIDENT_STATUS.REPLAYED);
      expect(replay.data.incidents[0]?.audit_checksum).not.toBe(
        initialChecksum
      );
    }
  });

  it("blocks cross-tenant IDOR access with HTTP 403 OWN19_FORBIDDEN_TENANT_ACCESS", async () => {
    const { adapter } = createAdapterHarness();

    const actorMismatch = await adapter.checkPermission({
      contract: OWN19_CONTRACT,
      tenantId: "tenant-alpha",
      actorTenantId: "tenant-beta",
      subject: { type: "user", id: "usr-1" },
      resource: { type: "project", id: "proj-1", tenantId: "tenant-alpha" },
      permission: "read",
    });

    expect(actorMismatch.ok).toBe(false);
    if (!actorMismatch.ok) {
      expect(actorMismatch.error.httpStatus).toBe(403);
      expect(actorMismatch.error.code).toBe(
        OWN19_ERROR_CODES.FORBIDDEN_TENANT_ACCESS
      );
    }

    const resourceMismatch = await adapter.writeRelationships({
      contract: OWN19_CONTRACT,
      tenantId: "tenant-alpha",
      actorTenantId: "tenant-alpha",
      idempotencyKey: "idor-write-1",
      updates: [
        {
          operation: REBAC_WRITE_OPERATION.CREATE,
          resource: { type: "project", id: "proj-2", tenantId: "tenant-beta" },
          relation: "owner",
          subject: { type: "user", id: "usr-1" },
        },
      ],
    });

    expect(resourceMismatch.ok).toBe(false);
    if (!resourceMismatch.ok) {
      expect(resourceMismatch.error.httpStatus).toBe(403);
      expect(resourceMismatch.error.code).toBe(
        OWN19_ERROR_CODES.FORBIDDEN_TENANT_ACCESS
      );
    }
  });

  it("deduplicates writes per tenant using Idempotency-Key without cross-tenant leakage", async () => {
    const { adapter, control } = createAdapterHarness();

    const makeWrite = (tenantId: string): WriteRelationshipsRequest => ({
      contract: OWN19_CONTRACT,
      tenantId,
      actorTenantId: tenantId,
      idempotencyKey: "shared-idem-key-42",
      updates: [
        {
          operation: REBAC_WRITE_OPERATION.TOUCH,
          resource: { type: "project", id: "proj-1", tenantId },
          relation: "editor",
          subject: { type: "user", id: "usr-1" },
        },
      ],
    });

    const first = await adapter.writeRelationships(makeWrite("tenant-alpha"));
    const duplicate = await adapter.writeRelationships(
      makeWrite("tenant-alpha")
    );
    const otherTenant = await adapter.writeRelationships(
      makeWrite("tenant-beta")
    );

    expect(first.ok).toBe(true);
    expect(duplicate.ok).toBe(true);
    expect(otherTenant.ok).toBe(true);

    if (first.ok && duplicate.ok && otherTenant.ok) {
      expect(first.data.deduplicated).toBe(false);
      expect(duplicate.data.deduplicated).toBe(true);
      expect(duplicate.data.zedToken).toBe(first.data.zedToken);
      expect(otherTenant.data.deduplicated).toBe(false);
    }

    // Only 2 remote writes occurred (1 for tenant-alpha, 1 for tenant-beta)
    expect(control.writeCalls).toBe(2);
  });

  it("serves REST endpoints and SSE CloudEvents stream via handleRebacHttpRequest", async () => {
    const { adapter } = createAdapterHarness();

    const writeReq = new Request(
      "https://webstudio.local/api/v2/rj_webstudio/r22-authzed-rebac-tenant-isolation",
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-tenant-id": "tenant-alpha",
          "x-actor-tenant-id": "tenant-alpha",
          "idempotency-key": "http-write-1",
          "x-correlation-id": "corr-http-1",
        },
        body: JSON.stringify({
          action: "write",
          contract: OWN19_CONTRACT,
          updates: [
            {
              operation: REBAC_WRITE_OPERATION.TOUCH,
              resource: {
                type: "project",
                id: "proj-1",
                tenantId: "tenant-alpha",
              },
              relation: "editor",
              subject: { type: "user", id: "usr-1" },
            },
          ],
        }),
      }
    );

    const writeRes = await handleRebacHttpRequest(writeReq, adapter);
    expect(writeRes.status).toBe(200);
    expect(writeRes.headers.get("x-correlation-id")).toBe("corr-http-1");

    const sseReq = new Request(
      "https://webstudio.local/api/v2/rj_webstudio/r22-authzed-rebac-tenant-isolation?tenantId=tenant-alpha&stream=sse",
      {
        method: "GET",
        headers: {
          accept: "text/event-stream",
          "x-actor-tenant-id": "tenant-alpha",
        },
      }
    );

    const sseRes = await handleRebacHttpRequest(sseReq, adapter);
    expect(sseRes.status).toBe(200);
    expect(sseRes.headers.get("content-type")).toContain("text/event-stream");

    const sseBody = await sseRes.text();
    expect(sseBody).toContain(`event: ${OWN19_EVENT_TYPE}`);
    expect(sseBody).toContain("STREAM_SNAPSHOT");
    expect(sseBody).toContain("RELATIONSHIPS_WRITTEN");
  });
});
