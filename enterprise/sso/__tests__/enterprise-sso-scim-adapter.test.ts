import { performance } from "node:perf_hooks";
import { beforeEach, describe, expect, it } from "vitest";
import type {
  AuditLogEntry,
  CloudEventEnvelope,
  EnterpriseErrorResponse,
  EnterpriseOperationResponse,
  EnterpriseScimSyncStore,
  RebacTupleDiff,
} from "../index";
import {
  ENTERPRISE_SCIM_SYNC_ENTITY,
  ENTERPRISE_SSO_EVENT_TYPE,
  ENTERPRISE_SSO_ROUTE,
  GENESIS_AUDIT_HASH,
  OWN_19_CONTRACT_ID,
  OWN_19_SCHEMA_VERSION,
  SCIM_PROPAGATION_SLA_MS,
  createEnterpriseScimSyncStore,
  executeEnterpriseSsoOrScimOperation,
  handleEnterpriseSsoAction,
  handleEnterpriseSsoLoader,
  resetDefaultEnterpriseScimSyncStore,
  syncScimGroupToRebacTuples,
  validateOwn19Payload,
  verifyImmutableAuditChain,
} from "../index";

const FIXED_NOW = new Date("2026-12-18T00:00:00.000Z");
const FIXED_NOW_SEC = Math.floor(FIXED_NOW.getTime() / 1000);

const buildSamlPayload = (overrides?: Record<string, unknown>) => {
  return {
    contractVersion: OWN_19_SCHEMA_VERSION,
    tenantId: "tenant-acme-01",
    actorId: "idp-okta-01",
    protocol: "saml",
    externalGroupId: "grp-eng-admins",
    roleMapping: "admin",
    members: [],
    idempotencyKey: "idem-saml-0001",
    expectedIssuer: "https://idp.acme.example/saml",
    expectedAudience: "https://webstudio.atelier.example/sp",
    samlAssertion: {
      assertionId: "saml-assert-991",
      issuer: "https://idp.acme.example/saml",
      audience: "https://webstudio.atelier.example/sp",
      nameId: "alice@acme.example",
      sessionIndex: "sess-1001",
      notBefore: "2026-12-17T23:55:00.000Z",
      notOnOrAfter: "2026-12-18T00:15:00.000Z",
      signatureDigest: "a1b2c3d4e5f60718293a4b5c6d7e8f90",
      groups: ["grp-eng-admins"],
    },
    ...overrides,
  };
};

const buildOidcPayload = (overrides?: Record<string, unknown>) => {
  return {
    contractVersion: OWN_19_SCHEMA_VERSION,
    tenantId: "tenant-acme-01",
    actorId: "idp-entra-01",
    protocol: "oidc",
    externalGroupId: "grp-designers",
    roleMapping: "editor",
    members: [],
    idempotencyKey: "idem-oidc-0001",
    expectedIssuer: "https://login.acme.example/v2.0",
    expectedAudience: "rj-webstudio-client",
    oidcAssertion: {
      tokenId: "jti-oidc-772",
      issuer: "https://login.acme.example/v2.0",
      audience: "rj-webstudio-client",
      subject: "usr-bob-42",
      email: "bob@acme.example",
      nonce: "nonce-xyz-987",
      issuedAt: FIXED_NOW_SEC - 60,
      expiresAt: FIXED_NOW_SEC + 3600,
      signatureDigest: "f0e1d2c3b4a5968778695a4b3c2d1e0f",
      groups: ["grp-designers"],
    },
    ...overrides,
  };
};

const buildScimPayload = (overrides?: Record<string, unknown>) => {
  return {
    contractVersion: OWN_19_SCHEMA_VERSION,
    tenantId: "tenant-acme-01",
    actorId: "scim-provisioner-01",
    protocol: "scim",
    scimOperation: "POST",
    externalGroupId: "grp-eng-admins",
    roleMapping: "admin",
    members: [
      { userId: "usr-alice", email: "alice@acme.example", active: true },
      { userId: "usr-bob", email: "bob@acme.example", active: true },
      { userId: "usr-carol", email: "carol@acme.example", active: false },
    ],
    idempotencyKey: "idem-scim-post-0001",
    ...overrides,
  };
};

describe("Feature 27: Enterprise SSO (SAML/OIDC), SCIM & Immutable Audit Log", () => {
  let store: EnterpriseScimSyncStore;

  beforeEach(() => {
    store = createEnterpriseScimSyncStore();
    resetDefaultEnterpriseScimSyncStore();
  });

  describe("OWN-19 (contracts.auth.rebac.grpc.v1) strict schema validation", () => {
    it("rejects payloads missing contractVersion or using invalid protocol/roleMapping", () => {
      const invalid = validateOwn19Payload({
        contractVersion: "contracts.auth.rebac.grpc.v0",
        tenantId: "!invalid-tenant",
        actorId: "",
        protocol: "ldap",
        externalGroupId: "",
        roleMapping: "Super Admin!",
        members: "not-an-array",
        idempotencyKey: "ab",
      });

      expect(invalid.ok).toBe(false);
      if (!invalid.ok) {
        const fields = invalid.issues.map((issue) => issue.field);
        expect(fields).toContain("contractVersion");
        expect(fields).toContain("tenantId");
        expect(fields).toContain("actorId");
        expect(fields).toContain("protocol");
        expect(fields).toContain("idempotencyKey");
        expect(fields).toContain("members");
      }
    });

    it("requires externalGroupId, snake_case roleMapping, and valid members for SCIM", () => {
      const invalidScim = validateOwn19Payload({
        contractVersion: OWN_19_SCHEMA_VERSION,
        tenantId: "tenant-acme-01",
        actorId: "scim-bot",
        protocol: "scim",
        externalGroupId: "",
        roleMapping: "Invalid-Role",
        members: [{ userId: "", active: "yes", email: "bad-email" }],
        idempotencyKey: "idem-scim-bad-01",
      });

      expect(invalidScim.ok).toBe(false);
      if (!invalidScim.ok) {
        const fields = invalidScim.issues.map((issue) => issue.field);
        expect(fields).toContain("externalGroupId");
        expect(fields).toContain("roleMapping");
        expect(fields).toContain("members[0].userId");
        expect(fields).toContain("members[0].active");
        expect(fields).toContain("members[0].email");
      }
    });
  });

  describe("SAML 2.0 & OIDC SSO assertion verification", () => {
    it("verifies a valid SAML 2.0 assertion, appends audit entry, and emits CloudEvent", async () => {
      const emitted: CloudEventEnvelope[] = [];
      const result = await executeEnterpriseSsoOrScimOperation(
        buildSamlPayload(),
        {
          store,
          authContext: { authenticatedTenantId: "tenant-acme-01" },
          onEvent: (event) => {
            emitted.push(event);
          },
          now: () => FIXED_NOW,
        }
      );

      expect(result.status).toBe(200);
      expect(result.body.ok).toBe(true);
      if (result.body.ok) {
        expect(result.body.entity).toBe(ENTERPRISE_SCIM_SYNC_ENTITY);
        expect(result.body.contractId).toBe(OWN_19_CONTRACT_ID);
        expect(result.body.ssoVerification?.verified).toBe(true);
        expect(result.body.ssoVerification?.subjectId).toBe(
          "alice@acme.example"
        );
        expect(result.body.auditEntry.sequence).toBe(1);
        expect(result.body.auditEntry.previousHash).toBe(GENESIS_AUDIT_HASH);
        expect(result.body.event.type).toBe(ENTERPRISE_SSO_EVENT_TYPE);
      }
      expect(emitted).toHaveLength(1);
      expect(emitted[0].data.protocol).toBe("saml");
    });

    it("rejects an expired SAML 2.0 assertion", async () => {
      const result = await executeEnterpriseSsoOrScimOperation(
        buildSamlPayload({
          samlAssertion: {
            assertionId: "saml-expired-1",
            issuer: "https://idp.acme.example/saml",
            audience: "https://webstudio.atelier.example/sp",
            nameId: "alice@acme.example",
            sessionIndex: "sess-expired",
            notBefore: "2026-12-17T22:00:00.000Z",
            notOnOrAfter: "2026-12-17T23:59:59.000Z",
            signatureDigest: "a1b2c3d4e5f60718293a4b5c6d7e8f90",
          },
        }),
        {
          store,
          authContext: { authenticatedTenantId: "tenant-acme-01" },
          now: () => FIXED_NOW,
        }
      );

      expect(result.status).toBe(400);
      expect(result.body.ok).toBe(false);
      if (!result.body.ok) {
        expect(result.body.errorCode).toBe("SSO_ASSERTION_INVALID");
      }
      expect(store.getAuditLog("tenant-acme-01")).toHaveLength(0);
    });

    it("verifies a valid OIDC assertion and rejects audience mismatch", async () => {
      const okResult = await executeEnterpriseSsoOrScimOperation(
        buildOidcPayload(),
        {
          store,
          authContext: { authenticatedTenantId: "tenant-acme-01" },
          now: () => FIXED_NOW,
        }
      );

      expect(okResult.status).toBe(200);
      expect(okResult.body.ok).toBe(true);
      if (okResult.body.ok) {
        expect(okResult.body.ssoVerification?.subjectId).toBe("usr-bob-42");
      }

      const badAudience = await executeEnterpriseSsoOrScimOperation(
        buildOidcPayload({
          idempotencyKey: "idem-oidc-0002",
          expectedAudience: "other-client",
        }),
        {
          store,
          authContext: { authenticatedTenantId: "tenant-acme-01" },
          now: () => FIXED_NOW,
        }
      );

      expect(badAudience.status).toBe(400);
      expect(badAudience.body.ok).toBe(false);
      if (!badAudience.body.ok) {
        expect(badAudience.body.errorCode).toBe("SSO_ASSERTION_INVALID");
      }
    });
  });

  describe("Atomic SCIM group-to-R22-ReBAC tuple diff & immediate deprovisioning", () => {
    it("computes exact addTuples/removeTuples across POST, PATCH, and DELETE and immediately revokes access", async () => {
      // 1. POST provisions alice & bob (carol is inactive so not provisioned)
      const postResult = await executeEnterpriseSsoOrScimOperation(
        buildScimPayload(),
        {
          store,
          authContext: { authenticatedTenantId: "tenant-acme-01" },
          now: () => FIXED_NOW,
        }
      );

      expect(postResult.status).toBe(200);
      expect(postResult.body.ok).toBe(true);
      if (postResult.body.ok) {
        expect(postResult.body.scimSync?.addTuples).toHaveLength(2);
        expect(postResult.body.scimSync?.removeTuples).toHaveLength(0);
        expect(postResult.body.scimSync?.slaMet).toBe(true);
      }

      expect(store.hasRebacAccess("tenant-acme-01", "usr-alice", "admin")).toBe(
        true
      );
      expect(store.hasRebacAccess("tenant-acme-01", "usr-bob", "admin")).toBe(
        true
      );
      expect(store.hasRebacAccess("tenant-acme-01", "usr-carol", "admin")).toBe(
        false
      );

      // 2. PATCH immediately deprovisions bob and adds dave atomically
      const patchResult = await executeEnterpriseSsoOrScimOperation(
        buildScimPayload({
          scimOperation: "PATCH",
          idempotencyKey: "idem-scim-patch-0002",
          members: [
            { userId: "usr-bob", active: false },
            { userId: "usr-dave", active: true },
          ],
        }),
        {
          store,
          authContext: { authenticatedTenantId: "tenant-acme-01" },
          now: () => FIXED_NOW,
        }
      );

      expect(patchResult.status).toBe(200);
      expect(patchResult.body.ok).toBe(true);
      if (patchResult.body.ok) {
        expect(
          patchResult.body.scimSync?.addTuples.map((t) => t.subject)
        ).toEqual(["user:usr-dave"]);
        expect(
          patchResult.body.scimSync?.removeTuples.map((t) => t.subject)
        ).toEqual(["user:usr-bob"]);
        expect(patchResult.body.scimSync?.deprovisionedUserIds).toEqual([
          "usr-bob",
        ]);
      }

      expect(store.hasRebacAccess("tenant-acme-01", "usr-bob", "admin")).toBe(
        false
      );
      expect(store.hasRebacAccess("tenant-acme-01", "usr-dave", "admin")).toBe(
        true
      );
      expect(store.hasRebacAccess("tenant-acme-01", "usr-alice", "admin")).toBe(
        true
      );

      // 3. DELETE with empty members deprovisions the entire group immediately
      const deleteResult = await executeEnterpriseSsoOrScimOperation(
        buildScimPayload({
          scimOperation: "DELETE",
          idempotencyKey: "idem-scim-delete-0003",
          members: [],
        }),
        {
          store,
          authContext: { authenticatedTenantId: "tenant-acme-01" },
          now: () => FIXED_NOW,
        }
      );

      expect(deleteResult.status).toBe(200);
      expect(deleteResult.body.ok).toBe(true);
      if (deleteResult.body.ok) {
        expect(deleteResult.body.scimSync?.removeTuples).toHaveLength(2);
        expect(deleteResult.body.scimSync?.activeTuples).toHaveLength(0);
      }

      expect(store.hasRebacAccess("tenant-acme-01", "usr-alice", "admin")).toBe(
        false
      );
      expect(store.hasRebacAccess("tenant-acme-01", "usr-dave", "admin")).toBe(
        false
      );
    });
  });

  describe("Append-only SHA-256 hash-chained immutable audit log", () => {
    it("maintains an unbroken SHA-256 chain across SSO and SCIM operations and detects tampering", async () => {
      await executeEnterpriseSsoOrScimOperation(buildSamlPayload(), {
        store,
        authContext: { authenticatedTenantId: "tenant-acme-01" },
        now: () => FIXED_NOW,
      });
      await executeEnterpriseSsoOrScimOperation(buildOidcPayload(), {
        store,
        authContext: { authenticatedTenantId: "tenant-acme-01" },
        now: () => FIXED_NOW,
      });
      await executeEnterpriseSsoOrScimOperation(buildScimPayload(), {
        store,
        authContext: { authenticatedTenantId: "tenant-acme-01" },
        now: () => FIXED_NOW,
      });

      const entries = store.getAuditLog("tenant-acme-01");
      expect(entries).toHaveLength(3);

      const intact = verifyImmutableAuditChain(entries);
      expect(intact.valid).toBe(true);
      expect(intact.checkedCount).toBe(3);
      expect(intact.brokenAtSequence).toBeNull();
      expect(intact.headHash).toBe(entries[2].entryHash);

      // Tamper with entry #2 actorId -> chain verification must fail at sequence 2
      const tampered: AuditLogEntry[] = [
        entries[0],
        { ...entries[1], actorId: "attacker-override" },
        entries[2],
      ];
      const tamperedCheck = verifyImmutableAuditChain(tampered);
      expect(tamperedCheck.valid).toBe(false);
      expect(tamperedCheck.brokenAtSequence).toBe(2);
      expect(tamperedCheck.reason).toContain("SHA-256 entry hash mismatch");
    });
  });

  describe("[SES-1] Tenant isolation & IDOR 403 denial", () => {
    it("denies cross-tenant mutation with 403 TENANT_ACCESS_DENIED", async () => {
      const result = await executeEnterpriseSsoOrScimOperation(
        buildScimPayload({ tenantId: "tenant-victim-99" }),
        {
          store,
          authContext: { authenticatedTenantId: "tenant-attacker-01" },
          now: () => FIXED_NOW,
        }
      );

      expect(result.status).toBe(403);
      expect(result.body.ok).toBe(false);
      if (!result.body.ok) {
        expect(result.body.errorCode).toBe("TENANT_ACCESS_DENIED");
      }
      expect(store.getAllTenantTuples("tenant-victim-99")).toHaveLength(0);
    });
  });

  describe("Idempotency replay & 409 conflict detection", () => {
    it("replays identical idempotencyKey without duplicating audit entries and returns 409 on payload conflict", async () => {
      const payload = buildScimPayload({ idempotencyKey: "idem-shared-101" });

      const first = await executeEnterpriseSsoOrScimOperation(payload, {
        store,
        authContext: { authenticatedTenantId: "tenant-acme-01" },
        now: () => FIXED_NOW,
      });
      expect(first.status).toBe(200);
      expect(first.body.ok).toBe(true);
      if (first.body.ok) {
        expect(first.body.idempotentReplay).toBe(false);
      }

      const replay = await executeEnterpriseSsoOrScimOperation(payload, {
        store,
        authContext: { authenticatedTenantId: "tenant-acme-01" },
        now: () => FIXED_NOW,
      });
      expect(replay.status).toBe(200);
      expect(replay.body.ok).toBe(true);
      if (replay.body.ok) {
        expect(replay.body.idempotentReplay).toBe(true);
      }
      expect(store.getAuditLog("tenant-acme-01")).toHaveLength(1);
      expect(store.getEmittedEvents("tenant-acme-01")).toHaveLength(1);

      const conflict = await executeEnterpriseSsoOrScimOperation(
        buildScimPayload({
          idempotencyKey: "idem-shared-101",
          roleMapping: "owner",
        }),
        {
          store,
          authContext: { authenticatedTenantId: "tenant-acme-01" },
          now: () => FIXED_NOW,
        }
      );
      expect(conflict.status).toBe(409);
      expect(conflict.body.ok).toBe(false);
      if (!conflict.body.ok) {
        expect(conflict.body.errorCode).toBe("IDEMPOTENCY_CONFLICT");
      }
    });
  });

  describe("[SES-2] Degraded fallback drill & [SES-3] CloudEvents emission", () => {
    it("stages atomic SCIM diff in durable queue with degraded:true while preserving audit chain and CloudEvent", async () => {
      const capturedEvents: CloudEventEnvelope[] = [];
      const capturedDiffs: RebacTupleDiff[] = [];

      const result = await executeEnterpriseSsoOrScimOperation(
        buildScimPayload({ idempotencyKey: "idem-degraded-01" }),
        {
          store,
          authContext: { authenticatedTenantId: "tenant-acme-01" },
          rebacTransport: (diff) => {
            capturedDiffs.push(diff);
            throw new Error("R22 ReBAC gRPC endpoint ECONNREFUSED");
          },
          onEvent: (event) => {
            capturedEvents.push(event);
          },
          now: () => FIXED_NOW,
        }
      );

      expect(capturedDiffs).toHaveLength(1);
      expect(result.status).toBe(202);
      expect(result.body.ok).toBe(true);
      if (result.body.ok) {
        expect(result.body.degraded).toBe(true);
        expect(result.body.queuedItemId).toBeDefined();
        expect(result.body.auditEntry.degraded).toBe(true);
        expect(result.body.auditEntry.summary.outcome).toBe("staged_degraded");
        expect(result.body.event.type).toBe(ENTERPRISE_SSO_EVENT_TYPE);
        expect(result.body.event.data.degraded).toBe(true);
      }

      const queue = store.getDegradedQueue("tenant-acme-01");
      expect(queue).toHaveLength(1);
      expect(queue[0].addTuples).toHaveLength(2);
      expect(queue[0].errorMessage).toContain("ECONNREFUSED");

      const chain = verifyImmutableAuditChain(
        store.getAuditLog("tenant-acme-01")
      );
      expect(chain.valid).toBe(true);
      expect(capturedEvents).toHaveLength(1);
    });
  });

  describe("SLA benchmark (< 50ms SCIM-to-ReBAC tuple propagation)", () => {
    it("propagates 500 provisioned and 250 deprovisioned SCIM members in strictly under 50ms", () => {
      const initialMembers = Array.from({ length: 500 }, (_, idx) => ({
        userId: `usr-bench-${idx}`,
        active: true,
      }));

      const t0 = performance.now();
      const provisionDiff = syncScimGroupToRebacTuples(store, {
        tenantId: "tenant-bench-01",
        externalGroupId: "grp-bench-all",
        roleMapping: "editor",
        operation: "POST",
        members: initialMembers,
      });
      const provisionElapsed = performance.now() - t0;

      expect(provisionDiff.addTuples).toHaveLength(500);
      expect(provisionDiff.propagationMs).toBeLessThan(SCIM_PROPAGATION_SLA_MS);
      expect(provisionElapsed).toBeLessThan(SCIM_PROPAGATION_SLA_MS);
      expect(provisionDiff.slaMet).toBe(true);

      const deprovisionMembers = Array.from({ length: 250 }, (_, idx) => ({
        userId: `usr-bench-${idx}`,
        active: false,
      }));

      const t1 = performance.now();
      const deprovisionDiff = syncScimGroupToRebacTuples(store, {
        tenantId: "tenant-bench-01",
        externalGroupId: "grp-bench-all",
        roleMapping: "editor",
        operation: "PATCH",
        members: deprovisionMembers,
      });
      const deprovisionElapsed = performance.now() - t1;

      expect(deprovisionDiff.removeTuples).toHaveLength(250);
      expect(deprovisionDiff.activeTuples).toHaveLength(250);
      expect(deprovisionDiff.propagationMs).toBeLessThan(
        SCIM_PROPAGATION_SLA_MS
      );
      expect(deprovisionElapsed).toBeLessThan(SCIM_PROPAGATION_SLA_MS);
      expect(deprovisionDiff.slaMet).toBe(true);
      expect(
        store.hasRebacAccess("tenant-bench-01", "usr-bench-0", "editor")
      ).toBe(false);
      expect(
        store.hasRebacAccess("tenant-bench-01", "usr-bench-499", "editor")
      ).toBe(true);
    });
  });

  describe("Remix loader/action HTTP route contract", () => {
    it("handles POST SCIM sync, GET audit log verification, degraded header drill, and IDOR 403 over Request/Response", async () => {
      const postReq = new Request(
        `https://builder.rjwebstudio.local${ENTERPRISE_SSO_ROUTE}`,
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-authenticated-tenant-id": "tenant-acme-01",
          },
          body: JSON.stringify(
            buildScimPayload({ idempotencyKey: "idem-http-01" })
          ),
        }
      );

      const postRes = await handleEnterpriseSsoAction(
        { request: postReq },
        { store, now: () => FIXED_NOW }
      );
      expect(postRes.status).toBe(200);
      const postJson = (await postRes.json()) as EnterpriseOperationResponse;
      expect(postJson.ok).toBe(true);
      expect(postJson.scimSync?.addTuples).toHaveLength(2);

      // Degraded drill via x-simulate-rebac-outage header
      const degradedReq = new Request(
        `https://builder.rjwebstudio.local${ENTERPRISE_SSO_ROUTE}`,
        {
          method: "PATCH",
          headers: {
            "content-type": "application/json",
            "x-authenticated-tenant-id": "tenant-acme-01",
            "x-simulate-rebac-outage": "true",
          },
          body: JSON.stringify(
            buildScimPayload({
              scimOperation: "PATCH",
              idempotencyKey: "idem-http-degraded-02",
              members: [{ userId: "usr-bob", active: false }],
            })
          ),
        }
      );

      const degradedRes = await handleEnterpriseSsoAction(
        { request: degradedReq },
        { store, now: () => FIXED_NOW }
      );
      expect(degradedRes.status).toBe(202);
      const degradedJson =
        (await degradedRes.json()) as EnterpriseOperationResponse;
      expect(degradedJson.degraded).toBe(true);
      expect(degradedJson.queuedItemId).toBeDefined();

      // GET loader verifies chain, checks revoked user access, and reports degraded queue depth
      const getReq = new Request(
        `https://builder.rjwebstudio.local${ENTERPRISE_SSO_ROUTE}?tenantId=tenant-acme-01&actorId=auditor-1&verifyChain=true&checkUserId=usr-bob&checkRole=admin`,
        {
          method: "GET",
          headers: {
            "x-authenticated-tenant-id": "tenant-acme-01",
          },
        }
      );

      const getRes = await handleEnterpriseSsoLoader(
        { request: getReq },
        { store }
      );
      expect(getRes.status).toBe(200);
      const getJson = (await getRes.json()) as {
        ok: boolean;
        auditEntries: AuditLogEntry[];
        chainVerification: { valid: boolean; checkedCount: number };
        degradedQueueDepth: number;
        accessCheck: { allowed: boolean };
      };
      expect(getJson.ok).toBe(true);
      expect(getJson.auditEntries).toHaveLength(2);
      expect(getJson.chainVerification.valid).toBe(true);
      expect(getJson.chainVerification.checkedCount).toBe(2);
      expect(getJson.degradedQueueDepth).toBe(1);
      expect(getJson.accessCheck.allowed).toBe(false);

      // Cross-tenant IDOR GET must return 403 TENANT_ACCESS_DENIED
      const idorReq = new Request(
        `https://builder.rjwebstudio.local${ENTERPRISE_SSO_ROUTE}?tenantId=tenant-acme-01&actorId=intruder-1`,
        {
          method: "GET",
          headers: {
            "x-authenticated-tenant-id": "tenant-other-99",
          },
        }
      );

      const idorRes = await handleEnterpriseSsoLoader(
        { request: idorReq },
        { store }
      );
      expect(idorRes.status).toBe(403);
      const idorJson = (await idorRes.json()) as EnterpriseErrorResponse;
      expect(idorJson.errorCode).toBe("TENANT_ACCESS_DENIED");
    });
  });
});
