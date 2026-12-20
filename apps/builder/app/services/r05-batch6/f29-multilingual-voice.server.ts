import { randomUUID } from "node:crypto";
import { performance } from "node:perf_hooks";
import { z } from "zod";
import {
  authenticateR05Request,
  buildNoStoreJsonResponse,
  type VerifiedPrincipal,
} from "../r05-auth-guard.server";
import {
  buildCloudEvent,
  canonicalJson,
  createSseProgressResponse,
  hmacSha256Hex,
  measureServerMs,
  sha256Canonical,
  verifyHmacConstantTime,
} from "../r05-batch1/resilience-and-crypto.server";
import type { Batch6RuntimeDeps } from "./runtime-composition.server";

export const F29_FEATURE_ID = "R05-F29" as const;
export const F29_CONTRACT_ID = "contracts.audio.tts.http.v1" as const;
export const F29_MODEL_KEY = "r05AudioMediaSessionsF29" as const;
export const F29_EVENT_TYPE =
  "com.atelier.r05.r02_multilingual_tts_r10_voice_command_mode.v1" as const;
export const F29_ROUTE_SOURCE = "/api/v2/multilingual-voice" as const;

const UNSAFE_SSML_PATTERNS: readonly string[] = [
  "<script",
  "javascript:",
  "<!ENTITY",
  "<!DOCTYPE",
  "onerror=",
];

export const f29VoiceRequestSchema = z.object({
  id: z.string().min(1).max(120).optional(),
  locale: z.string().min(2).max(16),
  voiceId: z.string().min(1).max(64),
  codec: z.enum(["opus", "pcm16", "wav"]).default("opus"),
  sampleRateHz: z.number().int().min(8_000).max(48_000).default(24_000),
  vadThreshold: z.number().min(0.1).max(0.95).default(0.5),
  textPrompt: z.string().min(1).max(4_000),
  voiceCommandMode: z.boolean().default(false),
  expectedVersion: z.number().int().positive().optional(),
  simulateUpstreamFailure: z.boolean().optional(),
  streamSse: z.boolean().optional(),
});

export type F29VoiceRequest = z.infer<typeof f29VoiceRequestSchema>;

export interface VoiceSynthesisSessionPlan {
  readonly tenantId: string;
  readonly locale: string;
  readonly voiceId: string;
  readonly codec: "opus" | "pcm16" | "wav";
  readonly sampleRateHz: number;
  readonly vadThreshold: number;
  readonly voiceCommandMode: boolean;
  readonly vadModel: "silero-vad-v5";
  readonly vadFrameMs: number;
  readonly vadFrameCount: number;
  readonly endpointSilenceMs: number;
  readonly chunkDurationMs: number;
  readonly chunkCount: number;
  readonly estimatedDurationMs: number;
  readonly estimatedBytes: number;
  readonly sessionDigest: string;
  readonly ttfaMs: number;
  readonly slaWithinBudget: boolean;
}

export const detectUnsafeSsml = (textPrompt: string): readonly string[] => {
  const lower = textPrompt.toLowerCase();
  const matched: string[] = [];
  for (const token of UNSAFE_SSML_PATTERNS) {
    if (lower.includes(token.toLowerCase())) {
      matched.push(token);
    }
  }
  return matched;
};

export const planVoiceSynthesisSession = (
  tenantId: string,
  input: F29VoiceRequest
): VoiceSynthesisSessionPlan => {
  const startMs = performance.now();
  const estimatedDurationMs = Math.max(
    320,
    Math.round((input.textPrompt.length / 14) * 1_000)
  );
  const vadFrameMs = 32;
  const vadFrameCount = Math.ceil(estimatedDurationMs / vadFrameMs);
  const endpointSilenceMs = Math.round(450 + (1 - input.vadThreshold) * 350);
  const chunkDurationMs = 20;
  const chunkCount = Math.max(
    1,
    Math.ceil(estimatedDurationMs / chunkDurationMs)
  );
  const estimatedBytes =
    input.codec === "opus"
      ? Math.round((estimatedDurationMs / 1_000) * 4_000)
      : Math.round((estimatedDurationMs / 1_000) * input.sampleRateHz * 2);

  const sessionDigest = sha256Canonical({
    tenantId,
    locale: input.locale,
    voiceId: input.voiceId,
    codec: input.codec,
    sampleRateHz: input.sampleRateHz,
    vadThreshold: input.vadThreshold,
    textPrompt: input.textPrompt,
    voiceCommandMode: input.voiceCommandMode,
    vadFrameCount,
    chunkCount,
  });

  const ttfaMs = measureServerMs(startMs);
  return {
    tenantId,
    locale: input.locale,
    voiceId: input.voiceId,
    codec: input.codec,
    sampleRateHz: input.sampleRateHz,
    vadThreshold: input.vadThreshold,
    voiceCommandMode: input.voiceCommandMode,
    vadModel: "silero-vad-v5",
    vadFrameMs,
    vadFrameCount,
    endpointSilenceMs,
    chunkDurationMs,
    chunkCount,
    estimatedDurationMs,
    estimatedBytes,
    sessionDigest,
    ttfaMs,
    slaWithinBudget: ttfaMs < 220,
  };
};

export const signAudioSession = (
  session: VoiceSynthesisSessionPlan | Record<string, unknown>,
  secret: string
): string => hmacSha256Hex(canonicalJson(session), secret);

export const verifyAudioSession = (
  session: VoiceSynthesisSessionPlan | Record<string, unknown>,
  signatureHex: string,
  secret: string
): boolean =>
  verifyHmacConstantTime(canonicalJson(session), signatureHex, secret);

const appendF29Audit = async (
  deps: Batch6RuntimeDeps,
  principal: VerifiedPrincipal,
  action: string,
  payloadHash: string
): Promise<string> => {
  const prevChecksum = await deps.repository.getLatestLedgerChecksum(
    principal.tenantId,
    F29_FEATURE_ID
  );
  const auditChecksum = sha256Canonical({
    prevChecksum,
    tenantId: principal.tenantId,
    featureId: F29_FEATURE_ID,
    actorId: principal.actorId,
    action,
    payloadHash,
  });
  await deps.repository.appendAuditLedger({
    id: randomUUID(),
    tenantId: principal.tenantId,
    featureId: F29_FEATURE_ID,
    actorId: principal.actorId,
    action,
    costUnits: 1,
    auditChecksum,
    prevChecksum,
  });
  return auditChecksum;
};

export const handleF29Loader = async (
  request: Request,
  deps: Batch6RuntimeDeps
): Promise<Response> => {
  const startMs = performance.now();
  const auth = await authenticateR05Request(request, deps.auth, {
    requiredRole: "viewer",
  });
  if (!auth.ok) {
    return auth.response;
  }
  const rate = deps.rateLimiter.consume(auth.principal.tenantId, 1);
  if (!rate.allowed) {
    return buildNoStoreJsonResponse(
      {
        error: {
          code: "RATE_LIMITED",
          message: "Rate limit exceeded for R05-F29.",
        },
      },
      429
    );
  }

  const url = new URL(request.url);
  const idParam = url.searchParams.get("id")?.trim();
  const streamSse =
    url.searchParams.get("stream") === "1" ||
    url.searchParams.get("stream") === "sse" ||
    (request.headers.get("accept")?.includes("text/event-stream") ?? false);

  const records = idParam
    ? [
        await deps.repository.findById(
          F29_MODEL_KEY,
          auth.principal.tenantId,
          idParam
        ),
      ].filter((r): r is NonNullable<typeof r> => r !== null)
    : await deps.repository.listByTenant(
        F29_MODEL_KEY,
        auth.principal.tenantId,
        50
      );

  if (idParam && records.length === 0) {
    return buildNoStoreJsonResponse(
      {
        error: {
          code: "NOT_FOUND",
          message: "Multilingual voice session not found for tenant.",
        },
      },
      404
    );
  }

  const ledger = await deps.repository.listLedgerEntries(
    auth.principal.tenantId,
    F29_FEATURE_ID,
    25
  );
  const circuitOpen = deps.circuitBreaker.isOpen(auth.principal.tenantId);

  if (streamSse) {
    return createSseProgressResponse([
      {
        id: randomUUID(),
        event: "voice_session.snapshot",
        data: {
          featureId: F29_FEATURE_ID,
          contract: F29_CONTRACT_ID,
          tenantId: auth.principal.tenantId,
          count: records.length,
          circuitState: circuitOpen ? "OPEN" : "CLOSED",
          latencyMs: measureServerMs(startMs),
        },
      },
      {
        id: randomUUID(),
        event: "voice_session.complete",
        data: { status: "ok", ledgerCount: ledger.length },
      },
    ]);
  }

  return buildNoStoreJsonResponse(
    {
      featureId: F29_FEATURE_ID,
      contract: F29_CONTRACT_ID,
      tenantId: auth.principal.tenantId,
      items: records,
      records,
      circuitState: circuitOpen ? "OPEN" : "CLOSED",
      degraded: circuitOpen,
      auditLedgerCount: ledger.length,
      latencyMs: measureServerMs(startMs),
    },
    200
  );
};

export const handleF29Action = async (
  request: Request,
  deps: Batch6RuntimeDeps
): Promise<Response> => {
  const startMs = performance.now();
  const method = request.method.toUpperCase();
  const auth = await authenticateR05Request(request, deps.auth, {
    requiredRole: method === "DELETE" ? "admin" : "editor",
  });
  if (!auth.ok) {
    return auth.response;
  }
  const rate = deps.rateLimiter.consume(auth.principal.tenantId, 1);
  if (!rate.allowed) {
    return buildNoStoreJsonResponse(
      {
        error: {
          code: "RATE_LIMITED",
          message: "Rate limit exceeded for R05-F29.",
        },
      },
      429
    );
  }

  if (method === "DELETE") {
    const url = new URL(request.url);
    const idParam = url.searchParams.get("id")?.trim();
    if (!idParam) {
      return buildNoStoreJsonResponse(
        {
          error: { code: "MISSING_ID", message: "Query param 'id' required." },
        },
        400
      );
    }
    const deleted = await deps.repository.softDelete(
      F29_MODEL_KEY,
      auth.principal.tenantId,
      idParam
    );
    if (!deleted) {
      return buildNoStoreJsonResponse(
        { error: { code: "NOT_FOUND", message: "Record not found." } },
        404
      );
    }
    const auditChecksum = await appendF29Audit(
      deps,
      auth.principal,
      "DELETE_VOICE_SESSION",
      sha256Canonical({ id: idParam })
    );
    return buildNoStoreJsonResponse(
      {
        featureId: F29_FEATURE_ID,
        deleted: true,
        id: idParam,
        auditChecksum,
        latencyMs: measureServerMs(startMs),
      },
      200
    );
  }

  let rawBody: unknown;
  try {
    rawBody = await request.json();
  } catch {
    return buildNoStoreJsonResponse(
      {
        error: { code: "INVALID_JSON", message: "Request body must be JSON." },
      },
      400
    );
  }

  const parsed = f29VoiceRequestSchema.safeParse(rawBody);
  if (!parsed.success) {
    return buildNoStoreJsonResponse(
      {
        error: {
          code: "VALIDATION_ERROR",
          message: "Invalid multilingual voice session payload.",
          issues: parsed.error.issues,
        },
      },
      400
    );
  }

  const payload = parsed.data;
  const unsafeTokens = detectUnsafeSsml(payload.textPrompt);
  if (unsafeTokens.length > 0) {
    return buildNoStoreJsonResponse(
      {
        error: {
          code: "UNSAFE_SSML_INPUT",
          message: "Unsafe SSML or script pattern detected in textPrompt.",
          violations: unsafeTokens,
        },
      },
      400
    );
  }

  const sessionPlan = planVoiceSynthesisSession(
    auth.principal.tenantId,
    payload
  );
  const payloadHash = sha256Canonical({
    locale: payload.locale,
    voiceId: payload.voiceId,
    codec: payload.codec,
    sampleRateHz: payload.sampleRateHz,
    vadThreshold: payload.vadThreshold,
    textPrompt: payload.textPrompt,
    voiceCommandMode: payload.voiceCommandMode,
  });

  let degraded = false;
  if (
    payload.simulateUpstreamFailure ||
    deps.circuitBreaker.isOpen(auth.principal.tenantId)
  ) {
    if (payload.simulateUpstreamFailure) {
      deps.circuitBreaker.recordFailure(auth.principal.tenantId);
    }
    degraded = true;
  } else {
    deps.circuitBreaker.recordSuccess(auth.principal.tenantId);
  }

  if (method === "PUT" || method === "PATCH") {
    if (!payload.id || payload.expectedVersion === undefined) {
      return buildNoStoreJsonResponse(
        {
          error: {
            code: "MISSING_VERSION_GUARD",
            message: "PUT/PATCH requires 'id' and 'expectedVersion'.",
          },
        },
        400
      );
    }
    const auditChecksum = await appendF29Audit(
      deps,
      auth.principal,
      "UPDATE_VOICE_SESSION",
      payloadHash
    );
    const sessionSignature = signAudioSession(
      sessionPlan,
      deps.encryptionSecret
    );
    const updated = await deps.repository.updateOptimistic(F29_MODEL_KEY, {
      id: payload.id,
      tenantId: auth.principal.tenantId,
      expectedVersion: payload.expectedVersion,
      status: degraded ? "DEGRADED_TEXT_FALLBACK" : "ACTIVE",
      payloadJson: payload,
      extraMetaJson: { payloadHash, sessionPlan, sessionSignature },
      auditChecksum,
      degraded,
    });
    if (!updated.updated || !updated.record) {
      return buildNoStoreJsonResponse(
        {
          error: {
            code: "VERSION_CONFLICT",
            message: "Optimistic lock conflict on R05-F29 record.",
          },
        },
        409
      );
    }
    return buildNoStoreJsonResponse(
      {
        featureId: F29_FEATURE_ID,
        contract: F29_CONTRACT_ID,
        record: updated.record,
        sessionPlan,
        sessionSignature,
        latencyMs: measureServerMs(startMs),
      },
      200
    );
  }

  const idempotencyKey =
    request.headers.get("Idempotency-Key")?.trim() ?? randomUUID();
  const existing = await deps.repository.findByIdempotencyKey(
    F29_MODEL_KEY,
    auth.principal.tenantId,
    idempotencyKey
  );
  if (existing) {
    const existingHash = (
      existing.extraMetaJson as { readonly payloadHash?: string } | null
    )?.payloadHash;
    if (existingHash && existingHash !== payloadHash) {
      return buildNoStoreJsonResponse(
        {
          error: {
            code: "IDEMPOTENCY_KEY_CONFLICT",
            message: "Idempotency-Key reused with different payload.",
          },
        },
        409
      );
    }
    return buildNoStoreJsonResponse(
      {
        featureId: F29_FEATURE_ID,
        contract: F29_CONTRACT_ID,
        replayed: true,
        record: existing,
        latencyMs: measureServerMs(startMs),
      },
      200
    );
  }

  const recordId = randomUUID();
  const auditChecksum = await appendF29Audit(
    deps,
    auth.principal,
    "CREATE_VOICE_SESSION",
    payloadHash
  );
  const sessionSignature = signAudioSession(sessionPlan, deps.encryptionSecret);
  const created = await deps.repository.createRecord(F29_MODEL_KEY, {
    id: recordId,
    tenantId: auth.principal.tenantId,
    idempotencyKey,
    status: degraded ? "DEGRADED_TEXT_FALLBACK" : "ACTIVE",
    payloadJson: payload,
    extraMetaJson: { payloadHash, sessionPlan, sessionSignature },
    auditChecksum,
    degraded,
  });

  const event = buildCloudEvent({
    type: F29_EVENT_TYPE,
    source: F29_ROUTE_SOURCE,
    subject: created.id,
    data: {
      tenantId: auth.principal.tenantId,
      locale: payload.locale,
      voiceId: payload.voiceId,
      codec: payload.codec,
      voiceCommandMode: payload.voiceCommandMode,
      sessionDigest: sessionPlan.sessionDigest,
      ttfaMs: sessionPlan.ttfaMs,
      slaWithinBudget: sessionPlan.slaWithinBudget,
      degraded,
    },
  });

  if (payload.streamSse) {
    return createSseProgressResponse([
      {
        id: randomUUID(),
        event: "voice_session.planned",
        data: {
          recordId: created.id,
          sessionDigest: sessionPlan.sessionDigest,
          vadFrameCount: sessionPlan.vadFrameCount,
          chunkCount: sessionPlan.chunkCount,
          ttfaMs: sessionPlan.ttfaMs,
        },
      },
      {
        id: randomUUID(),
        event: "voice_session.completed",
        data: { eventId: event.id, sessionSignature, degraded },
      },
    ]);
  }

  return buildNoStoreJsonResponse(
    {
      featureId: F29_FEATURE_ID,
      contract: F29_CONTRACT_ID,
      record: created,
      sessionPlan,
      sessionSignature,
      event,
      latencyMs: measureServerMs(startMs),
    },
    201
  );
};
