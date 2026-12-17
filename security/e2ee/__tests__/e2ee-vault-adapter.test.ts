import { randomBytes } from "node:crypto";
import { performance } from "node:perf_hooks";
import { describe, expect, it } from "vitest";
import {
  action as remixAction,
  loader as remixLoader,
} from "../../../apps/builder/app/routes/api.v2.rj_webstudio.r08-zero-knowledge-e2ee-sensitive-vault-mode";
import {
  AUDIT_LEDGER_ENTITY,
  CACHED_REBAC_SLA_P99_MS,
  FEATURE_ID,
  GENESIS_AUDIT_HASH,
  OWNERSHIP_CONTRACT,
  REBAC_GRPC_CONTRACT,
  VAULT_EVENT_TYPE,
  VAULT_ROUTE_PATH,
  createZeroKnowledgeVaultAdapter,
  defaultZeroKnowledgeVaultAdapter,
  sha256Hex,
  validateOwn19VaultEnvelope,
  verifyAuditLedgerChain,
} from "../index";
import type {
  SecurityAuditLedgerEntry,
  VaultCloudEvent,
  VaultServiceResponse,
  ZeroKnowledgeVaultEnvelopeInput,
} from "../index";

const makeValidEnvelope = (
  overrides: Partial<ZeroKnowledgeVaultEnvelopeInput> = {}
): ZeroKnowledgeVaultEnvelopeInput => {
  return {
    tenantId: "tenant-alpha",
    actorId: "actor-owner-1",
    vaultId: "vault-secret-01",
    keyVersion: 1,
    algorithm: "AES-256-GCM",
    ciphertextB64: randomBytes(32).toString("base64"),
    ivB64: randomBytes(12).toString("base64"),
    authTagB64: randomBytes(16).toString("base64"),
    wrappedDekB64: randomBytes(40).toString("base64"),
    aadHash: sha256Hex("tenant-alpha:vault-secret-01:v1"),
    idempotencyKey: "idem-key-00000001",
    operation: "STORE_ENVELOPE",
    ...overrides,
  };
};

describe("R05-F18: R08 Zero-Knowledge E2EE Sensitive Vault Mode (OWN-19)", () => {
  it("validates OWN-19 AES-256-GCM vault envelope and rejects plaintext or raw key payloads", () => {
    const valid = makeValidEnvelope();
    const okResult = validateOwn19VaultEnvelope(valid);
    expect(okResult.ok).toBe(true);

    const invalidAlgo = validateOwn19VaultEnvelope({
      ...valid,
      algorithm: "AES-128-CBC",
    });
    expect(invalidAlgo.ok).toBe(false);
    if (!invalidAlgo.ok) {
      expect(invalidAlgo.code).toBe("SCHEMA_VALIDATION_ERROR");
      expect(invalidAlgo.httpStatus).toBe(400);
    }

    const invalidIv = validateOwn19VaultEnvelope({
      ...valid,
      ivB64: randomBytes(8).toString("base64"),
    });
    expect(invalidIv.ok).toBe(false);

    const withPlaintext = validateOwn19VaultEnvelope({
      ...valid,
      plaintext: "super-secret-value",
    });
    expect(withPlaintext.ok).toBe(false);
    if (!withPlaintext.ok) {
      expect(withPlaintext.code).toBe("ZERO_KNOWLEDGE_VIOLATION");
      expect(withPlaintext.httpStatus).toBe(422);
    }

    const withNestedRawKey = validateOwn19VaultEnvelope({
      ...valid,
      metadata: {
        nested: {
          rawDek: "00112233445566778899aabbccddeeff",
        },
      },
    });
    expect(withNestedRawKey.ok).toBe(false);
    if (!withNestedRawKey.ok) {
      expect(withNestedRawKey.code).toBe("ZERO_KNOWLEDGE_VIOLATION");
      expect(withNestedRawKey.httpStatus).toBe(422);
    }

    const pemPrivateKeyB64 = Buffer.from(
      "-----BEGIN PRIVATE KEY-----\nMIIEvQIBADANBgkqhkiG9w0BAQEFAASCBKcw\n-----END PRIVATE KEY-----",
      "utf8"
    ).toString("base64");
    const withPemKey = validateOwn19VaultEnvelope({
      ...valid,
      wrappedDekB64: pemPrivateKeyB64,
    });
    expect(withPemKey.ok).toBe(false);
    if (!withPemKey.ok) {
      expect(withPemKey.code).toBe("ZERO_KNOWLEDGE_VIOLATION");
      expect(withPemKey.httpStatus).toBe(422);
    }
  });

  it("evaluates Zanzibar direct + transitive group tuples with bounded TTL cache", () => {
    let fakeNow = 1_700_000_000_000;
    const adapter = createZeroKnowledgeVaultAdapter({
      cacheTtlMs: 5_000,
      cacheMaxEntries: 4,
      nowFn: () => fakeNow,
      initialTuples: [
        {
          tenantId: "tenant-alpha",
          objectType: "vault",
          objectId: "vault-01",
          relation: "owner",
          subjectType: "actor",
          subjectId: "actor-owner",
        },
        {
          tenantId: "tenant-alpha",
          objectType: "group",
          objectId: "grp-sec-ops",
          relation: "member",
          subjectType: "actor",
          subjectId: "actor-transitive",
        },
        {
          tenantId: "tenant-alpha",
          objectType: "group",
          objectId: "grp-vault-admins",
          relation: "member",
          subjectType: "group",
          subjectId: "grp-sec-ops",
        },
        {
          tenantId: "tenant-alpha",
          objectType: "vault",
          objectId: "vault-01",
          relation: "vault_editor",
          subjectType: "group",
          subjectId: "grp-vault-admins",
        },
        {
          tenantId: "tenant-alpha",
          objectType: "group",
          objectId: "grp-sec-ops",
          relation: "member",
          subjectType: "group",
          subjectId: "grp-vault-admins",
        },
      ],
    });

    const ownerRead = adapter.evaluateZanzibarVaultAccess({
      tenantId: "tenant-alpha",
      actorId: "actor-owner",
      vaultId: "vault-01",
      requiredRelation: "vault_reader",
    });
    expect(ownerRead.allowed).toBe(true);
    expect(ownerRead.matchedRelation).toBe("owner");
    expect(ownerRead.cached).toBe(false);
    expect(ownerRead.contract).toBe(REBAC_GRPC_CONTRACT);

    const transitiveEdit = adapter.evaluateZanzibarVaultAccess({
      tenantId: "tenant-alpha",
      actorId: "actor-transitive",
      vaultId: "vault-01",
      requiredRelation: "vault_editor",
    });
    expect(transitiveEdit.allowed).toBe(true);
    expect(transitiveEdit.matchedRelation).toBe("vault_editor");
    expect(transitiveEdit.path).toEqual([
      "actor:actor-transitive",
      "group:grp-sec-ops",
      "group:grp-vault-admins",
      "relation:vault_editor",
      "vault:vault-01",
    ]);

    const cachedHit = adapter.evaluateZanzibarVaultAccess({
      tenantId: "tenant-alpha",
      actorId: "actor-transitive",
      vaultId: "vault-01",
      requiredRelation: "vault_editor",
    });
    expect(cachedHit.allowed).toBe(true);
    expect(cachedHit.cached).toBe(true);

    const transitiveOwnerDenied = adapter.evaluateZanzibarVaultAccess({
      tenantId: "tenant-alpha",
      actorId: "actor-transitive",
      vaultId: "vault-01",
      requiredRelation: "owner",
    });
    expect(transitiveOwnerDenied.allowed).toBe(false);

    fakeNow += 6_000;
    const afterTtlExpiry = adapter.evaluateZanzibarVaultAccess({
      tenantId: "tenant-alpha",
      actorId: "actor-transitive",
      vaultId: "vault-01",
      requiredRelation: "vault_editor",
    });
    expect(afterTtlExpiry.cached).toBe(false);
    expect(afterTtlExpiry.allowed).toBe(true);
  });

  it("maintains tamper-evident hash-chained rj_webstudio_security_audit_ledger_f18", () => {
    const adapter = createZeroKnowledgeVaultAdapter({
      initialTuples: [
        {
          tenantId: "tenant-alpha",
          objectType: "vault",
          objectId: "vault-ledger-01",
          relation: "owner",
          subjectType: "actor",
          subjectId: "actor-owner-1",
        },
      ],
    });

    const storeRes = adapter.storeOrRotateEnvelope(
      makeValidEnvelope({
        vaultId: "vault-ledger-01",
        idempotencyKey: "idem-ledger-0001",
      }),
      { tenantId: "tenant-alpha", actorId: "actor-owner-1" }
    );
    expect(storeRes.status).toBe(201);

    const retrieveRes = adapter.retrieveEnvelope("vault-ledger-01", {
      tenantId: "tenant-alpha",
      actorId: "actor-owner-1",
    });
    expect(retrieveRes.status).toBe(200);

    const rotateRes = adapter.storeOrRotateEnvelope(
      makeValidEnvelope({
        vaultId: "vault-ledger-01",
        keyVersion: 2,
        operation: "ROTATE_KEY",
        idempotencyKey: "idem-ledger-0002",
      }),
      { tenantId: "tenant-alpha", actorId: "actor-owner-1" }
    );
    expect(rotateRes.status).toBe(201);
    expect(rotateRes.code).toBe("VAULT_KEY_ROTATED");

    const ledger = adapter.getAuditLedger();
    expect(ledger.length).toBe(3);
    expect(ledger[0].entity).toBe(AUDIT_LEDGER_ENTITY);
    expect(ledger[0].previousHash).toBe(GENESIS_AUDIT_HASH);
    expect(ledger[1].previousHash).toBe(ledger[0].entryHash);
    expect(ledger[2].previousHash).toBe(ledger[1].entryHash);

    const verified = adapter.verifyAuditLedger();
    expect(verified.valid).toBe(true);
    expect(verified.checkedCount).toBe(3);

    const tampered: SecurityAuditLedgerEntry[] = ledger.map((entry, idx) => {
      if (idx === 1) {
        return { ...entry, actorId: "actor-spoofed" };
      }
      return entry;
    });
    const tamperedCheck = verifyAuditLedgerChain(tampered);
    expect(tamperedCheck.valid).toBe(false);
    expect(tamperedCheck.brokenAtSequence).toBe(1);
  });

  it("enforces [SES-1] ReBAC tenant isolation and IDOR 403 TENANT_ACCESS_DENIED", () => {
    const adapter = createZeroKnowledgeVaultAdapter({
      initialTuples: [
        {
          tenantId: "tenant-alpha",
          objectType: "vault",
          objectId: "vault-isolated-01",
          relation: "owner",
          subjectType: "actor",
          subjectId: "actor-alpha",
        },
        {
          tenantId: "tenant-beta",
          objectType: "vault",
          objectId: "vault-isolated-01",
          relation: "owner",
          subjectType: "actor",
          subjectId: "actor-beta",
        },
      ],
    });

    const stored = adapter.storeOrRotateEnvelope(
      makeValidEnvelope({
        tenantId: "tenant-alpha",
        actorId: "actor-alpha",
        vaultId: "vault-isolated-01",
        idempotencyKey: "idem-idor-000001",
      }),
      { tenantId: "tenant-alpha", actorId: "actor-alpha" }
    );
    expect(stored.status).toBe(201);

    const crossTenantWrite = adapter.storeOrRotateEnvelope(
      makeValidEnvelope({
        tenantId: "tenant-alpha",
        actorId: "actor-alpha",
        vaultId: "vault-isolated-01",
        idempotencyKey: "idem-idor-000002",
      }),
      { tenantId: "tenant-beta", actorId: "actor-beta" }
    );
    expect(crossTenantWrite.status).toBe(403);
    expect(crossTenantWrite.code).toBe("TENANT_ACCESS_DENIED");

    const crossTenantRead = adapter.retrieveEnvelope("vault-isolated-01", {
      tenantId: "tenant-beta",
      actorId: "actor-beta",
    });
    expect(crossTenantRead.status).toBe(403);
    expect(crossTenantRead.code).toBe("TENANT_ACCESS_DENIED");

    const unauthorizedActorRead = adapter.retrieveEnvelope(
      "vault-isolated-01",
      {
        tenantId: "tenant-alpha",
        actorId: "actor-intruder",
      }
    );
    expect(unauthorizedActorRead.status).toBe(403);
    expect(unauthorizedActorRead.code).toBe("TENANT_ACCESS_DENIED");
  });

  it("handles idempotency replay (200) and conflicting payload (409 IDEMPOTENCY_CONFLICT)", () => {
    const adapter = createZeroKnowledgeVaultAdapter({
      initialTuples: [
        {
          tenantId: "tenant-alpha",
          objectType: "vault",
          objectId: "vault-idem-01",
          relation: "vault_editor",
          subjectType: "actor",
          subjectId: "actor-editor",
        },
      ],
    });

    const envelope = makeValidEnvelope({
      tenantId: "tenant-alpha",
      actorId: "actor-editor",
      vaultId: "vault-idem-01",
      idempotencyKey: "idem-stable-key-99",
    });

    const first = adapter.storeOrRotateEnvelope(envelope, {
      tenantId: "tenant-alpha",
      actorId: "actor-editor",
    });
    expect(first.status).toBe(201);
    expect(first.idempotencyReplayed).toBe(false);

    const replay = adapter.storeOrRotateEnvelope(envelope, {
      tenantId: "tenant-alpha",
      actorId: "actor-editor",
    });
    expect(replay.status).toBe(200);
    expect(replay.code).toBe("IDEMPOTENCY_REPLAY");
    expect(replay.idempotencyReplayed).toBe(true);
    expect(replay.data?.envelopeId).toBe(first.data?.envelopeId);

    const conflict = adapter.storeOrRotateEnvelope(
      {
        ...envelope,
        ciphertextB64: randomBytes(32).toString("base64"),
      },
      { tenantId: "tenant-alpha", actorId: "actor-editor" }
    );
    expect(conflict.status).toBe(409);
    expect(conflict.code).toBe("IDEMPOTENCY_CONFLICT");
  });

  it("enforces [SES-2] degraded fallback mode: fail-closed mutations & cached read-only reads", () => {
    const adapter = createZeroKnowledgeVaultAdapter({
      initialTuples: [
        {
          tenantId: "tenant-alpha",
          objectType: "vault",
          objectId: "vault-degraded-01",
          relation: "owner",
          subjectType: "actor",
          subjectId: "actor-owner-1",
        },
      ],
    });

    const auth = { tenantId: "tenant-alpha", actorId: "actor-owner-1" };
    const stored = adapter.storeOrRotateEnvelope(
      makeValidEnvelope({
        vaultId: "vault-degraded-01",
        idempotencyKey: "idem-degraded-001",
      }),
      auth
    );
    expect(stored.status).toBe(201);

    const warmRead = adapter.retrieveEnvelope("vault-degraded-01", auth);
    expect(warmRead.status).toBe(200);
    expect(warmRead.degraded).toBe(false);

    adapter.setUpstreamHealth(false, "R08_KMS_GRPC_TIMEOUT");

    const blockedRotate = adapter.storeOrRotateEnvelope(
      makeValidEnvelope({
        vaultId: "vault-degraded-01",
        keyVersion: 2,
        operation: "ROTATE_KEY",
        idempotencyKey: "idem-degraded-002",
      }),
      auth
    );
    expect(blockedRotate.status).toBe(503);
    expect(blockedRotate.code).toBe("UPSTREAM_KMS_REBAC_UNAVAILABLE");
    expect(blockedRotate.degraded).toBe(true);
    expect(blockedRotate.fallbackReason).toBe("R08_KMS_GRPC_TIMEOUT");

    const degradedRead = adapter.retrieveEnvelope("vault-degraded-01", auth);
    expect(degradedRead.status).toBe(200);
    expect(degradedRead.code).toBe("VAULT_ENVELOPE_RETRIEVED_DEGRADED");
    expect(degradedRead.degraded).toBe(true);
    expect(degradedRead.fallbackReason).toBe("R08_KMS_GRPC_TIMEOUT");
    expect(degradedRead.rebacCached).toBe(true);
    expect(degradedRead.data?.ciphertextB64).toBe(stored.data?.ciphertextB64);

    adapter.clearDecisionCache();
    const coldDegradedRead = adapter.retrieveEnvelope(
      "vault-degraded-01",
      auth
    );
    expect(coldDegradedRead.status).toBe(503);
    expect(coldDegradedRead.degraded).toBe(true);
    expect(coldDegradedRead.rebacCached).toBe(false);
  });

  it("emits [SES-3] CloudEvents with exact event type and audit linkage", () => {
    const receivedEvents: VaultCloudEvent[] = [];
    const adapter = createZeroKnowledgeVaultAdapter({
      eventEmitter: (event) => {
        receivedEvents.push(event);
      },
      initialTuples: [
        {
          tenantId: "tenant-alpha",
          objectType: "vault",
          objectId: "vault-events-01",
          relation: "owner",
          subjectType: "actor",
          subjectId: "actor-owner-1",
        },
      ],
    });

    const res = adapter.storeOrRotateEnvelope(
      makeValidEnvelope({
        vaultId: "vault-events-01",
        idempotencyKey: "idem-events-0001",
      }),
      { tenantId: "tenant-alpha", actorId: "actor-owner-1" }
    );
    expect(res.status).toBe(201);
    expect(receivedEvents.length).toBe(1);

    const event = receivedEvents[0];
    expect(event.specversion).toBe("1.0");
    expect(event.type).toBe(VAULT_EVENT_TYPE);
    expect(event.source).toBe(VAULT_ROUTE_PATH);
    expect(event.data.featureId).toBe(FEATURE_ID);
    expect(event.data.ownership).toBe(OWNERSHIP_CONTRACT);
    expect(event.data.contract).toBe(REBAC_GRPC_CONTRACT);
    expect(event.data.entity).toBe(AUDIT_LEDGER_ENTITY);
    expect(event.data.auditEntryHash).toBe(res.auditEntryHash);
    expect(adapter.getEmittedEvents().length).toBe(1);
  });

  it("meets < 6ms P99 cached ReBAC decision latency SLA benchmark", () => {
    const adapter = createZeroKnowledgeVaultAdapter({
      initialTuples: [
        {
          tenantId: "tenant-sla",
          objectType: "group",
          objectId: "grp-bench",
          relation: "member",
          subjectType: "actor",
          subjectId: "actor-bench",
        },
        {
          tenantId: "tenant-sla",
          objectType: "vault",
          objectId: "vault-bench",
          relation: "vault_reader",
          subjectType: "group",
          subjectId: "grp-bench",
        },
      ],
    });

    const req = {
      tenantId: "tenant-sla",
      actorId: "actor-bench",
      vaultId: "vault-bench",
      requiredRelation: "vault_reader" as const,
    };

    const warm = adapter.evaluateZanzibarVaultAccess(req);
    expect(warm.allowed).toBe(true);
    expect(warm.cached).toBe(false);

    const samplesMs: number[] = [];
    const iterations = 250;
    for (let i = 0; i < iterations; i += 1) {
      const t0 = performance.now();
      const decision = adapter.evaluateZanzibarVaultAccess(req);
      const elapsed = performance.now() - t0;
      expect(decision.cached).toBe(true);
      expect(decision.allowed).toBe(true);
      samplesMs.push(elapsed);
    }

    samplesMs.sort((a, b) => a - b);
    const p99Index = Math.min(
      samplesMs.length - 1,
      Math.ceil(samplesMs.length * 0.99) - 1
    );
    const p99Ms = samplesMs[p99Index];
    expect(p99Ms).toBeLessThan(CACHED_REBAC_SLA_P99_MS);
  });

  it("satisfies Remix loader and action route contract", async () => {
    defaultZeroKnowledgeVaultAdapter.addTuple({
      tenantId: "tenant-route",
      objectType: "vault",
      objectId: "vault-route-01",
      relation: "owner",
      subjectType: "actor",
      subjectId: "actor-route-1",
    });

    const unauthRes = await remixLoader({
      request: new Request(
        `https://app.local${VAULT_ROUTE_PATH}?vaultId=vault-route-01`
      ),
    });
    expect(unauthRes.status).toBe(401);

    const envelope = makeValidEnvelope({
      tenantId: "tenant-route",
      actorId: "actor-route-1",
      vaultId: "vault-route-01",
      idempotencyKey: "idem-remix-route-01",
    });

    const postRes = await remixAction({
      request: new Request(`https://app.local${VAULT_ROUTE_PATH}`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-tenant-id": "tenant-route",
          "x-actor-id": "actor-route-1",
        },
        body: JSON.stringify(envelope),
      }),
    });
    expect(postRes.status).toBe(201);
    const postJson = (await postRes.json()) as VaultServiceResponse;
    expect(postJson.ok).toBe(true);
    expect(postJson.featureId).toBe(FEATURE_ID);
    expect(postJson.contract).toBe(REBAC_GRPC_CONTRACT);

    const getRes = await remixLoader({
      request: new Request(
        `https://app.local${VAULT_ROUTE_PATH}?vaultId=vault-route-01`,
        {
          method: "GET",
          headers: {
            "x-tenant-id": "tenant-route",
            "x-actor-id": "actor-route-1",
          },
        }
      ),
    });
    expect(getRes.status).toBe(200);
    const getJson = (await getRes.json()) as VaultServiceResponse;
    expect(getJson.ok).toBe(true);
    expect(getJson.code).toBe("VAULT_ENVELOPE_RETRIEVED");
  });
});
