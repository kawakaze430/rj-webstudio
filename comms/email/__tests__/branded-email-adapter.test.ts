import { generateKeyPairSync } from "node:crypto";
import { performance } from "node:perf_hooks";
import { beforeEach, describe, expect, it } from "vitest";
import {
  action,
  loader,
} from "../../../apps/builder/app/routes/api.v2.rj_webstudio.r25-branded-email-edge-inbound-reply-pipe";
import {
  BrandedEmailEdgeAdapter,
  CLOUD_EVENT_TYPE,
  ENQUEUE_SLA_MS,
  ENTITY_NAME,
  FEATURE_ID,
  ROUTE_PATH,
  RPC_CONTRACT_VERSION,
  defaultBrandedEmailAdapter,
  mintReplyAddress,
  signDkimEnvelope,
  validateMtaStsPolicy,
  validateOwn18Payload,
  verifyDkimEnvelope,
  verifyInboundReplyToken,
} from "../index";
import type { AuthContext, CloudEventEnvelope } from "../index";

const TENANT_A_AUTH: AuthContext = {
  tenantId: "tenant-atelier-a",
  actorId: "actor-ops-1",
  roles: ["comms:admin"],
};

const TENANT_B_AUTH: AuthContext = {
  tenantId: "tenant-atelier-b",
  actorId: "actor-ops-2",
  roles: ["comms:admin"],
};

const makeOutboundPayload = (
  overrides: Record<string, unknown> = {}
): Record<string, unknown> => {
  return {
    contract: RPC_CONTRACT_VERSION,
    operation: "outbound_dispatch",
    tenantId: TENANT_A_AUTH.tenantId,
    actorId: TENANT_A_AUTH.actorId,
    fromDomain: "mail.atelier-brand.example",
    to: "client@customer.example",
    subject: "Your Atelier Build Preview Is Live",
    htmlBody: "<p>Hello! Your branded build is ready to review.</p>",
    textBody: "Hello! Your branded build is ready to review.",
    threadId: "thread-build-2026-01",
    mtaStsMode: "enforce",
    idempotencyKey: "idem-key-outbound-0001",
    ...overrides,
  };
};

describe("R05-F26: R25 Branded Email Edge & Inbound Reply Pipe", () => {
  beforeEach(() => {
    defaultBrandedEmailAdapter.getStore().clear();
  });

  describe("OWN-18 (contracts.download.rpc.v1) schema validation", () => {
    it("accepts a valid outbound OWN-18 payload", () => {
      const result = validateOwn18Payload(makeOutboundPayload());
      expect(result.valid).toBe(true);
      expect(result.issues).toHaveLength(0);
      expect(result.data?.contract).toBe(RPC_CONTRACT_VERSION);
      expect(result.data?.fromDomain).toBe("mail.atelier-brand.example");
    });

    it("rejects mismatched contract versions, header injection, and invalid fields", () => {
      const result = validateOwn18Payload(
        makeOutboundPayload({
          contract: "contracts.legacy.v0",
          fromDomain: "not a domain",
          to: "victim@example.com\r\nBcc: evil@attacker.example",
          subject: "Injected\nX-Evil: 1",
          mtaStsMode: "invalid-mode",
          idempotencyKey: "short",
        })
      );
      expect(result.valid).toBe(false);
      const fields = result.issues.map((issue) => issue.field);
      expect(fields).toContain("contract");
      expect(fields).toContain("fromDomain");
      expect(fields).toContain("to");
      expect(fields).toContain("subject");
      expect(fields).toContain("mtaStsMode");
      expect(fields).toContain("idempotencyKey");
    });
  });

  describe("DKIM signing & MTA-STS policy validation", () => {
    it("signs and verifies DKIM envelopes with HMAC-SHA256 and detects tampering", () => {
      const signInput = {
        fromDomain: "mail.atelier-brand.example",
        selector: "r25",
        from: "no-reply@mail.atelier-brand.example",
        to: "client@customer.example",
        subject: "Signed Update",
        replyTo: "reply+token@reply.mail.atelier-brand.example",
        threadId: "thread-dkim-1",
        tenantId: TENANT_A_AUTH.tenantId,
        htmlBody: "<p>Verified HTML body</p>",
        textBody: "Verified text body",
        hmacSecret: "unit-test-dkim-secret",
      };

      const envelope = signDkimEnvelope(signInput);
      expect(envelope.algorithm).toBe("hmac-sha256");
      expect(envelope.headerValue).toContain("v=1; a=hmac-sha256;");
      expect(envelope.headerValue).toContain("d=mail.atelier-brand.example;");
      expect(envelope.headerValue).toContain("s=r25;");
      expect(verifyDkimEnvelope(envelope, signInput)).toBe(true);
      expect(
        verifyDkimEnvelope(envelope, {
          ...signInput,
          textBody: "Tampered text body",
        })
      ).toBe(false);
    });

    it("signs and verifies DKIM envelopes with RSA-SHA256 keypairs", () => {
      const { privateKey, publicKey } = generateKeyPairSync("rsa", {
        modulusLength: 2048,
        publicKeyEncoding: { type: "spki", format: "pem" },
        privateKeyEncoding: { type: "pkcs8", format: "pem" },
      });

      const baseInput = {
        fromDomain: "mail.atelier-brand.example",
        selector: "rsa25",
        from: "no-reply@mail.atelier-brand.example",
        to: "client@customer.example",
        subject: "RSA Signed Update",
        replyTo: "reply+token@reply.mail.atelier-brand.example",
        threadId: "thread-rsa-1",
        tenantId: TENANT_A_AUTH.tenantId,
        htmlBody: "<p>RSA HTML</p>",
        textBody: "RSA text",
      };

      const envelope = signDkimEnvelope({
        ...baseInput,
        algorithm: "rsa-sha256",
        privateKeyPem: privateKey,
      });

      expect(envelope.algorithm).toBe("rsa-sha256");
      expect(
        verifyDkimEnvelope(envelope, {
          ...baseInput,
          publicKeyPem: publicKey,
        })
      ).toBe(true);
      expect(
        verifyDkimEnvelope(envelope, {
          ...baseInput,
          subject: "Altered Subject",
          publicKeyPem: publicKey,
        })
      ).toBe(false);
    });

    it("enforces MTA-STS policy modes and rejects mode 'none' or short max_age", () => {
      const enforced = validateMtaStsPolicy(
        "mail.atelier-brand.example",
        "enforce",
        604_800
      );
      expect(enforced.valid).toBe(true);
      expect(enforced.tlsRequired).toBe(true);

      const testing = validateMtaStsPolicy(
        "mail.atelier-brand.example",
        "testing",
        604_800
      );
      expect(testing.valid).toBe(true);
      expect(testing.warning).toBeDefined();

      const nonePolicy = validateMtaStsPolicy(
        "mail.atelier-brand.example",
        "none"
      );
      expect(nonePolicy.valid).toBe(false);
      expect(nonePolicy.code).toBe("MTA_STS_POLICY_VIOLATION");

      const shortAge = validateMtaStsPolicy(
        "mail.atelier-brand.example",
        "enforce",
        60
      );
      expect(shortAge.valid).toBe(false);
      expect(shortAge.code).toBe("INVALID_MAX_AGE");
    });
  });

  describe("Inbound HMAC reply-token minting & anti-forgery verification", () => {
    it("mints a signed reply-to address and routes inbound replies back to tenant+thread", async () => {
      const secret = "reply-hmac-secret-test";
      const minted = mintReplyAddress({
        tenantId: TENANT_A_AUTH.tenantId,
        threadId: "thread-inbound-77",
        replyDomain: "reply.atelier-brand.example",
        secret,
        expiresAtMs: Date.now() + 60_000,
      });

      expect(minted.replyToAddress).toContain("@reply.atelier-brand.example");
      const verified = verifyInboundReplyToken(minted.replyToAddress, secret);
      expect(verified.valid).toBe(true);
      expect(verified.tenantId).toBe(TENANT_A_AUTH.tenantId);
      expect(verified.threadId).toBe("thread-inbound-77");

      // Forged signature must fail
      const forgedAddress = `${minted.replyToAddress.slice(0, minted.replyToAddress.indexOf("@") - 4)}AAAA@reply.atelier-brand.example`;
      const forgedResult = verifyInboundReplyToken(forgedAddress, secret);
      expect(forgedResult.valid).toBe(false);
      expect(forgedResult.code).toBe("FORGED_REPLY_TOKEN");

      // Expired token must fail
      const expired = verifyInboundReplyToken(
        minted.replyToAddress,
        secret,
        minted.expiresAtMs + 1
      );
      expect(expired.valid).toBe(false);
      expect(expired.code).toBe("EXPIRED_REPLY_TOKEN");

      // End-to-end inbound ingestion through adapter
      const adapter = new BrandedEmailEdgeAdapter({ replyTokenSecret: secret });
      const inboundResult = await adapter.execute(
        makeOutboundPayload({
          operation: "inbound_reply",
          to: minted.replyToAddress,
          threadId: "thread-inbound-77",
          subject: "Re: Your Atelier Build Preview Is Live",
          textBody: "Looks great, please publish to production!",
          idempotencyKey: "idem-inbound-reply-0001",
        }),
        TENANT_A_AUTH
      );
      expect(inboundResult.ok).toBe(true);
      if (inboundResult.ok) {
        expect(inboundResult.record.status).toBe("inbound_ingested");
        expect(inboundResult.record.tenantId).toBe(TENANT_A_AUTH.tenantId);
        expect(inboundResult.record.threadId).toBe("thread-inbound-77");
      }
    });
  });

  describe("[SES-1] ReBAC tenant isolation & IDOR 403 denial", () => {
    it("denies cross-tenant dispatch, cross-tenant reply token hijacking, and cross-tenant log reads", async () => {
      const adapter = new BrandedEmailEdgeAdapter({
        replyTokenSecret: "ses1-secret",
      });

      // Cross-tenant POST dispatch
      const idorDispatch = await adapter.execute(
        makeOutboundPayload({
          tenantId: TENANT_A_AUTH.tenantId,
          idempotencyKey: "idem-idor-dispatch-1",
        }),
        TENANT_B_AUTH
      );
      expect(idorDispatch.ok).toBe(false);
      if (!idorDispatch.ok) {
        expect(idorDispatch.statusCode).toBe(403);
        expect(idorDispatch.code).toBe("TENANT_ACCESS_DENIED");
      }

      // Legitimate Tenant A dispatch
      const legit = await adapter.execute(
        makeOutboundPayload({ idempotencyKey: "idem-tenant-a-legit-1" }),
        TENANT_A_AUTH
      );
      expect(legit.ok).toBe(true);
      if (!legit.ok) {
        return;
      }

      // Cross-tenant reply token hijacking (Tenant B trying to ingest Tenant A's minted reply-to)
      const hijackReply = await adapter.execute(
        makeOutboundPayload({
          operation: "inbound_reply",
          tenantId: TENANT_B_AUTH.tenantId,
          actorId: TENANT_B_AUTH.actorId,
          to: legit.record.replyToAddress,
          threadId: legit.record.threadId,
          idempotencyKey: "idem-idor-reply-hijack-1",
        }),
        TENANT_B_AUTH
      );
      expect(hijackReply.ok).toBe(false);
      if (!hijackReply.ok) {
        expect(hijackReply.statusCode).toBe(403);
        expect(hijackReply.code).toBe("TENANT_ACCESS_DENIED");
      }

      // Cross-tenant GET by tenantId
      const idorList = adapter.queryDeliveryLogs(
        TENANT_B_AUTH,
        TENANT_A_AUTH.tenantId
      );
      expect(idorList.ok).toBe(false);
      if (!idorList.ok) {
        expect(idorList.statusCode).toBe(403);
        expect(idorList.code).toBe("TENANT_ACCESS_DENIED");
      }

      // Cross-tenant GET by deliveryId
      const idorById = adapter.queryDeliveryLogs(
        TENANT_B_AUTH,
        TENANT_B_AUTH.tenantId,
        legit.record.deliveryId
      );
      expect(idorById.ok).toBe(false);
      if (!idorById.ok) {
        expect(idorById.statusCode).toBe(403);
        expect(idorById.code).toBe("TENANT_ACCESS_DENIED");
      }
    });
  });

  describe("Idempotency replay & 409 conflict detection", () => {
    it("replays identical requests without duplicate sends and returns 409 on payload conflict", async () => {
      let transportCalls = 0;
      const adapter = new BrandedEmailEdgeAdapter({
        relayTransport: async (record) => {
          transportCalls += 1;
          return { ok: true, providerMessageId: `msg-${record.deliveryId}` };
        },
      });

      const payload = makeOutboundPayload({
        idempotencyKey: "idem-dedup-key-0042",
      });

      const first = await adapter.execute(payload, TENANT_A_AUTH);
      expect(first.ok).toBe(true);
      if (!first.ok) {
        return;
      }
      expect(first.statusCode).toBe(201);
      expect(first.idempotentReplay).toBe(false);
      expect(transportCalls).toBe(1);

      // Identical replay
      const replay = await adapter.execute(payload, TENANT_A_AUTH);
      expect(replay.ok).toBe(true);
      if (!replay.ok) {
        return;
      }
      expect(replay.statusCode).toBe(200);
      expect(replay.idempotentReplay).toBe(true);
      expect(replay.record.deliveryId).toBe(first.record.deliveryId);
      expect(transportCalls).toBe(1);
      expect(
        adapter.getStore().listByTenant(TENANT_A_AUTH.tenantId)
      ).toHaveLength(1);

      // Conflicting payload with same idempotencyKey
      const conflict = await adapter.execute(
        makeOutboundPayload({
          idempotencyKey: "idem-dedup-key-0042",
          subject: "Different Subject Should Trigger 409",
        }),
        TENANT_A_AUTH
      );
      expect(conflict.ok).toBe(false);
      if (!conflict.ok) {
        expect(conflict.statusCode).toBe(409);
        expect(conflict.code).toBe("IDEMPOTENCY_CONFLICT");
      }
      expect(transportCalls).toBe(1);
    });
  });

  describe("[SES-2] Degraded fallback drill & [SES-3] CloudEvents emission", () => {
    it("enqueues DKIM-signed envelope locally when R25 SMTP relay fails and emits CloudEvent", async () => {
      const emitted: CloudEventEnvelope[] = [];
      const adapter = new BrandedEmailEdgeAdapter({
        relayTransport: async () => {
          throw new Error("R25 SMTP edge relay ECONNREFUSED");
        },
        eventEmitter: (event) => {
          emitted.push(event);
        },
      });

      const result = await adapter.execute(
        makeOutboundPayload({
          idempotencyKey: "idem-degraded-drill-01",
        }),
        TENANT_A_AUTH
      );

      expect(result.ok).toBe(true);
      if (!result.ok) {
        return;
      }
      expect(result.statusCode).toBe(202);
      expect(result.degraded).toBe(true);
      expect(result.queuedForRelay).toBe(true);
      expect(result.record.status).toBe("queued_degraded");
      expect(result.record.dkim?.headerValue).toContain("v=1;");
      expect(result.record.fallbackReason).toContain("ECONNREFUSED");
      expect(
        adapter.getStore().listQueuedForRelay(TENANT_A_AUTH.tenantId)
      ).toHaveLength(1);

      expect(emitted).toHaveLength(1);
      const event = emitted[0];
      expect(event.specversion).toBe("1.0");
      expect(event.type).toBe(CLOUD_EVENT_TYPE);
      expect(event.source).toBe(ROUTE_PATH);
      expect(event.data.entity).toBe(ENTITY_NAME);
      expect(event.data.featureId).toBe(FEATURE_ID);
      expect(event.data.degraded).toBe(true);
      expect(event.data.queuedForRelay).toBe(true);
      expect(event.data.dkimSigned).toBe(true);
    });
  });

  describe("SLA benchmark (< 120ms enqueue latency)", () => {
    it("dispatches 25 branded emails with max enqueue latency well under 120ms", async () => {
      const adapter = new BrandedEmailEdgeAdapter();
      const latencies: number[] = [];

      for (let i = 0; i < 25; i += 1) {
        const start = performance.now();
        const res = await adapter.execute(
          makeOutboundPayload({
            idempotencyKey: `idem-sla-bench-${String(i).padStart(4, "0")}`,
            threadId: `thread-sla-${i}`,
          }),
          TENANT_A_AUTH
        );
        const elapsed = performance.now() - start;
        expect(res.ok).toBe(true);
        if (res.ok) {
          expect(res.enqueueLatencyMs).toBeLessThan(ENQUEUE_SLA_MS);
        }
        latencies.push(elapsed);
      }

      const maxLatency = Math.max(...latencies);
      expect(maxLatency).toBeLessThan(ENQUEUE_SLA_MS);
    });
  });

  describe("Remix loader & action route contract", () => {
    it("handles POST dispatch, GET tenant audit logs, IDOR 403, and 405 Method Not Allowed", async () => {
      const postReq = new Request(
        `https://builder.rjwebstudio.example${ROUTE_PATH}`,
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-tenant-id": TENANT_A_AUTH.tenantId,
            "x-actor-id": TENANT_A_AUTH.actorId,
            "x-actor-roles": "comms:admin",
          },
          body: JSON.stringify(
            makeOutboundPayload({ idempotencyKey: "idem-route-contract-01" })
          ),
        }
      );

      const postRes = await action({ request: postReq });
      expect(postRes.status).toBe(201);
      const postJson = (await postRes.json()) as {
        ok: boolean;
        entity: string;
        record: { deliveryId: string; replyToAddress: string };
      };
      expect(postJson.ok).toBe(true);
      expect(postJson.entity).toBe(ENTITY_NAME);
      expect(postJson.record.replyToAddress).toContain("reply+");

      // GET audit log for same tenant
      const getReq = new Request(
        `https://builder.rjwebstudio.example${ROUTE_PATH}?tenantId=${TENANT_A_AUTH.tenantId}`,
        {
          method: "GET",
          headers: {
            "x-tenant-id": TENANT_A_AUTH.tenantId,
            "x-actor-id": TENANT_A_AUTH.actorId,
          },
        }
      );
      const getRes = await loader({ request: getReq });
      expect(getRes.status).toBe(200);
      const getJson = (await getRes.json()) as {
        ok: boolean;
        total: number;
        records: ReadonlyArray<{ deliveryId: string }>;
      };
      expect(getJson.ok).toBe(true);
      expect(getJson.total).toBe(1);
      expect(getJson.records[0].deliveryId).toBe(postJson.record.deliveryId);

      // Cross-tenant GET denied with 403
      const idorReq = new Request(
        `https://builder.rjwebstudio.example${ROUTE_PATH}?tenantId=${TENANT_A_AUTH.tenantId}`,
        {
          method: "GET",
          headers: {
            "x-tenant-id": TENANT_B_AUTH.tenantId,
            "x-actor-id": TENANT_B_AUTH.actorId,
          },
        }
      );
      const idorRes = await loader({ request: idorReq });
      expect(idorRes.status).toBe(403);

      // Disallowed HTTP method on action
      const putReq = new Request(
        `https://builder.rjwebstudio.example${ROUTE_PATH}`,
        {
          method: "PUT",
          headers: {
            "x-tenant-id": TENANT_A_AUTH.tenantId,
            "x-actor-id": TENANT_A_AUTH.actorId,
          },
        }
      );
      const putRes = await action({ request: putReq });
      expect(putRes.status).toBe(405);
    });
  });
});
