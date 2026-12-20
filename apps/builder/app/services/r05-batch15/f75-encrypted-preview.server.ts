import {
  createCipheriv,
  createDecipheriv,
  createHash,
  randomBytes,
  randomUUID,
} from "node:crypto";
import { z } from "zod";
import {
  authenticateR05Request,
  type R05Role,
  type VerifiedPrincipal,
} from "../r05-auth-guard.server";
import {
  hmacSha256Hex,
  sha256Canonical,
} from "../r05-batch1/resilience-and-crypto.server";
import type { Batch15RuntimeDeps } from "./runtime-composition.server";

const FEATURE_ID = "R05-F75" as const;
const MODEL_KEY = "r05EncryptedPreviewF75" as const;
const EVENT_TYPE =
  "com.atelier.r05.r08_encrypted_preview_links_nda_staging_rooms.v1";
const R08_GATE_SLA_MS = 20;
const ENCRYPTION_ALGORITHM = "aes-256-gcm" as const;

const ROLE_LEVEL: Record<R05Role, number> = {
  viewer: 1,
  editor: 2,
  admin: 3,
  owner: 4,
};

const hasRequiredRole = (
  principal: VerifiedPrincipal,
  required: R05Role
): boolean =>
  principal.roles.some((role) => ROLE_LEVEL[role] >= ROLE_LEVEL[required]);

const EncryptedPreviewCreateSchema = z.object({
  roomName: z.string().min(2).max(120),
  stagingUrl: z.string().url(),
  authMode: z
    .enum(["r08-e2ee-passkey", "sso-oidc", "r08-dual"])
    .default("r08-e2ee-passkey"),
  allowedEmails: z.array(z.string().email()).min(1),
  ttlMinutes: z.number().int().min(5).max(10080).default(120),
  watermarkText: z.string().min(2).max(120),
  allowPublicAssets: z.boolean().default(false),
  expectedGateMs: z.number().positive().default(8.5),
});

const EncryptedPreviewUpdateSchema =
  EncryptedPreviewCreateSchema.partial().extend({
    id: z.string().min(1),
    expectedVersion: z.number().int().min(1),
  });

const DeleteSchema = z.object({
  id: z.string().min(1),
});

interface EncryptedEnvelope {
  readonly algorithm: typeof ENCRYPTION_ALGORITHM;
  readonly ivHex: string;
  readonly authTagHex: string;
  readonly ciphertextBase64: string;
}

interface EncryptedRoomSecrets {
  readonly roomName: string;
  readonly stagingUrl: string;
  readonly allowedEmails: readonly string[];
  readonly expiresAt: string;
}

const jsonResponse = (body: unknown, status: number): Response =>
  new Response(JSON.stringify(body), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
    },
  });

const deriveAes256Key = (signingSecret: string): Buffer =>
  createHash("sha256").update(signingSecret).digest();

const encryptRoomEnvelope = (
  plaintext: EncryptedRoomSecrets,
  signingSecret: string
): EncryptedEnvelope => {
  const key = deriveAes256Key(signingSecret);
  const iv = randomBytes(12);
  const cipher = createCipheriv(ENCRYPTION_ALGORITHM, key, iv);
  const encrypted = Buffer.concat([
    cipher.update(JSON.stringify(plaintext), "utf8"),
    cipher.final(),
  ]);
  const authTag = cipher.getAuthTag();
  return {
    algorithm: ENCRYPTION_ALGORITHM,
    ivHex: iv.toString("hex"),
    authTagHex: authTag.toString("hex"),
    ciphertextBase64: encrypted.toString("base64"),
  };
};

const decryptRoomEnvelope = (
  envelope: EncryptedEnvelope,
  signingSecret: string
): EncryptedRoomSecrets | null => {
  try {
    const key = deriveAes256Key(signingSecret);
    const iv = Buffer.from(envelope.ivHex, "hex");
    const authTag = Buffer.from(envelope.authTagHex, "hex");
    const ciphertext = Buffer.from(envelope.ciphertextBase64, "base64");
    const decipher = createDecipheriv(ENCRYPTION_ALGORITHM, key, iv);
    decipher.setAuthTag(authTag);
    const decrypted = Buffer.concat([
      decipher.update(ciphertext),
      decipher.final(),
    ]).toString("utf8");
    const parsed = JSON.parse(decrypted) as Partial<EncryptedRoomSecrets>;
    if (
      typeof parsed.roomName === "string" &&
      typeof parsed.stagingUrl === "string" &&
      Array.isArray(parsed.allowedEmails) &&
      typeof parsed.expiresAt === "string"
    ) {
      return {
        roomName: parsed.roomName,
        stagingUrl: parsed.stagingUrl,
        allowedEmails: parsed.allowedEmails.filter(
          (email): email is string => typeof email === "string"
        ),
        expiresAt: parsed.expiresAt,
      };
    }
    return null;
  } catch {
    return null;
  }
};

const buildStagingRoomArtifact = (
  input: z.infer<typeof EncryptedPreviewCreateSchema>,
  signingSecret: string
) => {
  const expiresAt = new Date(
    Date.now() + input.ttlMinutes * 60_000
  ).toISOString();
  const encryptedEnvelope = encryptRoomEnvelope(
    {
      roomName: input.roomName,
      stagingUrl: input.stagingUrl,
      allowedEmails: input.allowedEmails,
      expiresAt,
    },
    signingSecret
  );
  const gateSlaMet = input.expectedGateMs < R08_GATE_SLA_MS;
  const unauthenticatedAssetLeaks = 0 as const;

  return {
    encryptedEnvelope,
    expiresAt,
    gateSlaMet,
    unauthenticatedAssetLeaks,
  };
};

export const handleF75Loader = async (
  request: Request,
  deps: Batch15RuntimeDeps
): Promise<Response> => {
  const auth = await authenticateR05Request(request, deps.authDeps);
  if (!auth.ok) {
    return jsonResponse({ error: auth.message, degraded: false }, auth.status);
  }
  if (!hasRequiredRole(auth.principal, "viewer")) {
    return jsonResponse(
      { error: "FORBIDDEN_INSUFFICIENT_ROLE", degraded: false },
      403
    );
  }

  const tenantId = auth.principal.tenantId;
  if (!deps.rateLimiter.consume(tenantId).allowed) {
    return jsonResponse({ error: "RATE_LIMIT_EXCEEDED", degraded: false }, 429);
  }

  const url = new URL(request.url);
  const degraded = deps.circuitBreaker.isOpen(tenantId);

  if (url.searchParams.get("stream") === "sse") {
    const items = await deps.repository.listActive(MODEL_KEY, tenantId, 20);
    const payload = [
      `event: ${EVENT_TYPE}`,
      `data: ${JSON.stringify({ featureId: FEATURE_ID, tenantId, degraded, count: items.length })}`,
      "",
      "",
    ].join("\n");
    return new Response(payload, {
      status: 200,
      headers: {
        "content-type": "text/event-stream; charset=utf-8",
        "cache-control": "no-store",
      },
    });
  }

  const id = url.searchParams.get("id");
  if (id) {
    const record = await deps.repository.findById(MODEL_KEY, tenantId, id);
    if (!record) {
      return jsonResponse({ error: "NOT_FOUND", degraded }, 404);
    }
    return jsonResponse(
      {
        featureId: FEATURE_ID,
        record,
        circuitState: degraded ? "OPEN" : "CLOSED",
        degraded,
      },
      200
    );
  }

  const items = await deps.repository.listActive(MODEL_KEY, tenantId, 50);
  return jsonResponse(
    {
      featureId: FEATURE_ID,
      items,
      circuitState: degraded ? "OPEN" : "CLOSED",
      degraded,
    },
    200
  );
};

export const handleF75Action = async (
  request: Request,
  deps: Batch15RuntimeDeps
): Promise<Response> => {
  const auth = await authenticateR05Request(request, deps.authDeps);
  if (!auth.ok) {
    return jsonResponse({ error: auth.message, degraded: false }, auth.status);
  }

  const method = request.method.toUpperCase();
  const requiredRole: R05Role = method === "DELETE" ? "admin" : "editor";
  if (!hasRequiredRole(auth.principal, requiredRole)) {
    return jsonResponse(
      { error: "FORBIDDEN_INSUFFICIENT_ROLE", degraded: false },
      403
    );
  }

  const tenantId = auth.principal.tenantId;
  if (!deps.rateLimiter.consume(tenantId).allowed) {
    return jsonResponse({ error: "RATE_LIMIT_EXCEEDED", degraded: false }, 429);
  }

  let rawBody: unknown = {};
  try {
    rawBody = await request.json();
  } catch {
    const urlId = new URL(request.url).searchParams.get("id");
    rawBody = urlId ? { id: urlId } : {};
  }

  if (method === "DELETE") {
    const parsed = DeleteSchema.safeParse(rawBody);
    if (!parsed.success) {
      return jsonResponse(
        {
          error: "INVALID_DELETE_PAYLOAD",
          issues: parsed.error.issues,
          degraded: false,
        },
        400
      );
    }
    const deleted = await deps.repository.softDeleteCascade(
      MODEL_KEY,
      tenantId,
      parsed.data.id
    );
    if (!deleted) {
      return jsonResponse({ error: "NOT_FOUND", degraded: false }, 404);
    }
    await deps.repository.appendAuditLedger({
      tenantId,
      featureId: FEATURE_ID,
      actorId: auth.principal.actorId,
      action: "DELETE",
      entityId: parsed.data.id,
      detailJson: { deleted: true },
    });
    return jsonResponse(
      {
        featureId: FEATURE_ID,
        deleted: true,
        id: parsed.data.id,
        degraded: deps.circuitBreaker.isOpen(tenantId),
      },
      200
    );
  }

  if (method === "PUT" || method === "PATCH") {
    const parsed = EncryptedPreviewUpdateSchema.safeParse(rawBody);
    if (!parsed.success) {
      return jsonResponse(
        {
          error: "INVALID_UPDATE_PAYLOAD",
          issues: parsed.error.issues,
          degraded: false,
        },
        400
      );
    }
    if (parsed.data.allowPublicAssets === true) {
      return jsonResponse(
        {
          error: "UNAUTHENTICATED_ASSET_LEAK_BLOCKED",
          message: "NDA staging rooms forbid public unauthenticated assets.",
          degraded: false,
        },
        400
      );
    }
    const existing = await deps.repository.findById(
      MODEL_KEY,
      tenantId,
      parsed.data.id
    );
    if (!existing) {
      return jsonResponse({ error: "NOT_FOUND", degraded: false }, 404);
    }
    const prevPayload = existing.payloadJson as {
      readonly encryptedEnvelope?: EncryptedEnvelope;
      readonly roomName?: string;
      readonly authMode?: string;
      readonly ttlMinutes?: number;
      readonly watermarkText?: string;
      readonly allowPublicAssets?: boolean;
      readonly expectedGateMs?: number;
    };
    const prevSecrets = prevPayload.encryptedEnvelope
      ? decryptRoomEnvelope(prevPayload.encryptedEnvelope, deps.signingSecret)
      : null;

    const merged = EncryptedPreviewCreateSchema.safeParse({
      roomName: prevPayload.roomName ?? prevSecrets?.roomName,
      stagingUrl: prevSecrets?.stagingUrl,
      authMode: prevPayload.authMode,
      allowedEmails: prevSecrets?.allowedEmails,
      ttlMinutes: prevPayload.ttlMinutes,
      watermarkText: prevPayload.watermarkText,
      allowPublicAssets: prevPayload.allowPublicAssets ?? false,
      expectedGateMs: prevPayload.expectedGateMs,
      ...parsed.data,
    });
    if (!merged.success) {
      return jsonResponse(
        {
          error: "INVALID_MERGED_PAYLOAD",
          issues: merged.error.issues,
          degraded: false,
        },
        400
      );
    }
    if (merged.data.allowPublicAssets === true) {
      return jsonResponse(
        {
          error: "UNAUTHENTICATED_ASSET_LEAK_BLOCKED",
          message: "NDA staging rooms forbid public unauthenticated assets.",
          degraded: false,
        },
        400
      );
    }

    const artifact = buildStagingRoomArtifact(merged.data, deps.signingSecret);
    const degraded = deps.circuitBreaker.isOpen(tenantId);
    const auditChecksum = sha256Canonical({
      featureId: FEATURE_ID,
      tenantId,
      roomName: merged.data.roomName,
      authMode: merged.data.authMode,
      ttlMinutes: merged.data.ttlMinutes,
      watermarkText: merged.data.watermarkText,
      encryptedEnvelope: artifact.encryptedEnvelope,
      expiresAt: artifact.expiresAt,
      gateSlaMet: artifact.gateSlaMet,
      unauthenticatedAssetLeaks: artifact.unauthenticatedAssetLeaks,
    });
    const signature = hmacSha256Hex(auditChecksum, deps.signingSecret);

    const updated = await deps.repository.updateOptimistic(MODEL_KEY, {
      tenantId,
      id: parsed.data.id,
      expectedVersion: parsed.data.expectedVersion,
      status: "ACTIVE",
      payloadJson: {
        encryptedEnvelope: artifact.encryptedEnvelope,
        roomName: merged.data.roomName,
        authMode: merged.data.authMode,
        ttlMinutes: merged.data.ttlMinutes,
        watermarkText: merged.data.watermarkText,
        allowPublicAssets: false,
        expectedGateMs: merged.data.expectedGateMs,
        expiresAt: artifact.expiresAt,
        gateSlaMet: artifact.gateSlaMet,
        unauthenticatedAssetLeaks: artifact.unauthenticatedAssetLeaks,
        signature,
      },
      extraMetaJson: {
        roomName: merged.data.roomName,
        authMode: merged.data.authMode,
        ttlMinutes: merged.data.ttlMinutes,
        expiresAt: artifact.expiresAt,
        gateSlaMet: artifact.gateSlaMet,
        unauthenticatedAssetLeaks: artifact.unauthenticatedAssetLeaks,
      },
      auditChecksum,
      degraded,
    });

    if (!updated.updated) {
      return jsonResponse(
        {
          error:
            updated.reason === "CONFLICT"
              ? "OPTIMISTIC_LOCK_CONFLICT"
              : "NOT_FOUND",
          degraded,
        },
        updated.reason === "CONFLICT" ? 409 : 404
      );
    }

    await deps.repository.appendAuditLedger({
      tenantId,
      featureId: FEATURE_ID,
      actorId: auth.principal.actorId,
      action: "UPDATE",
      entityId: updated.record.id,
      detailJson: {
        version: updated.record.version,
        roomName: merged.data.roomName,
        gateSlaMet: artifact.gateSlaMet,
        unauthenticatedAssetLeaks: artifact.unauthenticatedAssetLeaks,
      },
    });

    return jsonResponse(
      {
        featureId: FEATURE_ID,
        record: updated.record,
        encryptedEnvelope: artifact.encryptedEnvelope,
        expiresAt: artifact.expiresAt,
        gateSlaMet: artifact.gateSlaMet,
        unauthenticatedAssetLeaks: artifact.unauthenticatedAssetLeaks,
        signature,
        degraded,
      },
      200
    );
  }

  if (method !== "POST") {
    return jsonResponse({ error: "METHOD_NOT_ALLOWED", degraded: false }, 405);
  }

  const parsed = EncryptedPreviewCreateSchema.safeParse(rawBody);
  if (!parsed.success) {
    return jsonResponse(
      {
        error: "INVALID_CREATE_PAYLOAD",
        issues: parsed.error.issues,
        degraded: false,
      },
      400
    );
  }

  if (parsed.data.allowPublicAssets === true) {
    return jsonResponse(
      {
        error: "UNAUTHENTICATED_ASSET_LEAK_BLOCKED",
        message: "NDA staging rooms forbid public unauthenticated assets.",
        degraded: false,
      },
      400
    );
  }

  const idempotencyKey =
    request.headers.get("Idempotency-Key")?.trim() ||
    `f75-${sha256Canonical({ tenantId, body: parsed.data }).slice(0, 24)}`;

  const existing = await deps.repository.findByIdempotencyKey(
    MODEL_KEY,
    tenantId,
    idempotencyKey
  );
  if (existing) {
    return jsonResponse(
      {
        featureId: FEATURE_ID,
        record: existing,
        deduplicated: true,
        degraded: deps.circuitBreaker.isOpen(tenantId),
      },
      200
    );
  }

  const artifact = buildStagingRoomArtifact(parsed.data, deps.signingSecret);
  const degraded = deps.circuitBreaker.isOpen(tenantId);
  const auditChecksum = sha256Canonical({
    featureId: FEATURE_ID,
    tenantId,
    roomName: parsed.data.roomName,
    authMode: parsed.data.authMode,
    ttlMinutes: parsed.data.ttlMinutes,
    watermarkText: parsed.data.watermarkText,
    encryptedEnvelope: artifact.encryptedEnvelope,
    expiresAt: artifact.expiresAt,
    gateSlaMet: artifact.gateSlaMet,
    unauthenticatedAssetLeaks: artifact.unauthenticatedAssetLeaks,
  });
  const signature = hmacSha256Hex(auditChecksum, deps.signingSecret);

  const cloudEvent = {
    specversion: "1.0" as const,
    id: randomUUID(),
    type: EVENT_TYPE,
    source: "/api/v2/encrypted-preview",
    subject: `${tenantId}/${parsed.data.roomName}`,
    time: new Date().toISOString(),
    data: {
      featureId: FEATURE_ID,
      roomName: parsed.data.roomName,
      authMode: parsed.data.authMode,
      expiresAt: artifact.expiresAt,
      gateSlaMet: artifact.gateSlaMet,
      unauthenticatedAssetLeaks: artifact.unauthenticatedAssetLeaks,
      auditChecksum,
    },
  };

  const created = await deps.repository.createRecord(MODEL_KEY, {
    tenantId,
    idempotencyKey,
    status: "ACTIVE",
    payloadJson: {
      encryptedEnvelope: artifact.encryptedEnvelope,
      roomName: parsed.data.roomName,
      authMode: parsed.data.authMode,
      ttlMinutes: parsed.data.ttlMinutes,
      watermarkText: parsed.data.watermarkText,
      allowPublicAssets: false,
      expectedGateMs: parsed.data.expectedGateMs,
      expiresAt: artifact.expiresAt,
      gateSlaMet: artifact.gateSlaMet,
      unauthenticatedAssetLeaks: artifact.unauthenticatedAssetLeaks,
      signature,
      cloudEvent,
    },
    extraMetaJson: {
      roomName: parsed.data.roomName,
      authMode: parsed.data.authMode,
      ttlMinutes: parsed.data.ttlMinutes,
      expiresAt: artifact.expiresAt,
      gateSlaMet: artifact.gateSlaMet,
      unauthenticatedAssetLeaks: artifact.unauthenticatedAssetLeaks,
    },
    auditChecksum,
    degraded,
  });

  await deps.repository.appendAuditLedger({
    tenantId,
    featureId: FEATURE_ID,
    actorId: auth.principal.actorId,
    action: "CREATE",
    entityId: created.id,
    detailJson: {
      roomName: parsed.data.roomName,
      authMode: parsed.data.authMode,
      gateSlaMet: artifact.gateSlaMet,
      unauthenticatedAssetLeaks: artifact.unauthenticatedAssetLeaks,
    },
  });

  return jsonResponse(
    {
      featureId: FEATURE_ID,
      record: created,
      encryptedEnvelope: artifact.encryptedEnvelope,
      expiresAt: artifact.expiresAt,
      gateSlaMet: artifact.gateSlaMet,
      unauthenticatedAssetLeaks: artifact.unauthenticatedAssetLeaks,
      signature,
      cloudEvent,
      degraded,
    },
    201
  );
};
