import { createHash, randomUUID } from "node:crypto";
import { performance } from "node:perf_hooks";

export const FEATURE_ID = "R05-F29" as const;
export const CONTRACT_OWNER = "OWN-09" as const;
export const CONTRACT_ID = "contracts.audio.tts.http.v1" as const;
export const ROUTE_PATH =
  "/api/v2/rj_webstudio/r02-multilingual-tts-r10-voice-command-mode" as const;
export const ENTITY_NAME = "rj_webstudio_audio_media_sessions_f29" as const;
export const CLOUD_EVENT_TYPE =
  "com.atelier.r05.r02_multilingual_tts_r10_voice_command_mode.v1" as const;
export const TTFA_SLA_MS = 220 as const;

export const SUPPORTED_LOCALES = [
  "en",
  "hi",
  "bn",
  "es",
  "fr",
  "de",
  "ja",
] as const;

export type SupportedLocale = (typeof SUPPORTED_LOCALES)[number];

export const AUDIO_SESSION_MODES = ["tts", "voice_command"] as const;
export type AudioSessionMode = (typeof AUDIO_SESSION_MODES)[number];

export const AUDIO_CODECS = ["pcm_16khz", "opus_24khz"] as const;
export type AudioCodec = (typeof AUDIO_CODECS)[number];

export const VOICE_COMMAND_INTENTS = [
  "create_section",
  "update_theme",
  "publish_site",
  "undo",
] as const;

export type VoiceCommandIntentName = (typeof VOICE_COMMAND_INTENTS)[number];

export interface VadFrameObject {
  readonly energy: number;
  readonly speechProbability: number;
  readonly timestampMs?: number;
}

export type VadFrameInput = number | VadFrameObject;

export interface AudioTtsVoiceCommandRequest {
  readonly tenantId: string;
  readonly actorId: string;
  readonly mode: AudioSessionMode;
  readonly locale: SupportedLocale;
  readonly voiceId: string;
  readonly codec: AudioCodec;
  readonly text: string;
  readonly vadFrames?: ReadonlyArray<VadFrameInput>;
  readonly idempotencyKey: string;
  readonly chunkDurationMs?: number;
}

export interface ValidatedAudioSessionRequest {
  readonly tenantId: string;
  readonly actorId: string;
  readonly mode: AudioSessionMode;
  readonly locale: SupportedLocale;
  readonly voiceId: string;
  readonly codec: AudioCodec;
  readonly text: string;
  readonly vadFrames: ReadonlyArray<NormalizedVadFrame>;
  readonly idempotencyKey: string;
  readonly chunkDurationMs: number;
}

export interface NormalizedVadFrame {
  readonly index: number;
  readonly energy: number;
  readonly speechProbability: number;
  readonly timestampMs: number;
}

export type SchemaValidationResult =
  | {
      readonly ok: true;
      readonly value: ValidatedAudioSessionRequest;
    }
  | {
      readonly ok: false;
      readonly code: "SCHEMA_VALIDATION_ERROR";
      readonly errors: ReadonlyArray<string>;
    };

export interface VadOptions {
  readonly speechThreshold?: number;
  readonly silenceThreshold?: number;
  readonly frameDurationMs?: number;
  readonly minSpeechFrames?: number;
  readonly minSilenceFrames?: number;
}

export interface VadSpeechSegment {
  readonly startFrame: number;
  readonly endFrame: number;
  readonly startMs: number;
  readonly endMs: number;
  readonly durationMs: number;
  readonly peakProbability: number;
  readonly meanEnergy: number;
}

export interface VadAnalysisResult {
  readonly frameCount: number;
  readonly frameDurationMs: number;
  readonly speechDetected: boolean;
  readonly segments: ReadonlyArray<VadSpeechSegment>;
  readonly totalSpeechMs: number;
  readonly speechRatio: number;
}

export interface AudioStreamChunk {
  readonly sequence: number;
  readonly timestampMs: number;
  readonly durationMs: number;
  readonly byteLength: number;
  readonly payloadBase64: string;
  readonly isFinal: boolean;
}

export interface SynthesizedAudioStreamInput {
  readonly text: string;
  readonly locale: SupportedLocale;
  readonly voiceId: string;
  readonly codec: AudioCodec;
  readonly chunkDurationMs?: number;
}

export interface SynthesizedAudioStreamResult {
  readonly codec: AudioCodec;
  readonly sampleRateHz: 16000 | 24000;
  readonly channels: 1;
  readonly chunkDurationMs: number;
  readonly chunks: ReadonlyArray<AudioStreamChunk>;
  readonly totalBytes: number;
  readonly totalDurationMs: number;
  readonly ttfaMs: number;
  readonly slaTargetMs: typeof TTFA_SLA_MS;
  readonly slaMet: boolean;
}

export interface VoiceCommandParseResult {
  readonly matched: boolean;
  readonly intent: VoiceCommandIntentName | "unknown";
  readonly confidence: number;
  readonly parameters: Readonly<Record<string, string | number | boolean>>;
  readonly rawUtterance: string;
  readonly locale: SupportedLocale;
}

export interface DegradedFallbackReceipt {
  readonly format: "ssml_text_only";
  readonly ssml: string;
  readonly plainText: string;
  readonly locale: SupportedLocale;
  readonly voiceId: string;
  readonly fallbackGeneratedAt: string;
}

export interface AudioMediaSessionRecord {
  readonly sessionId: string;
  readonly entity: typeof ENTITY_NAME;
  readonly contract: typeof CONTRACT_ID;
  readonly owner: typeof CONTRACT_OWNER;
  readonly tenantId: string;
  readonly actorId: string;
  readonly mode: AudioSessionMode;
  readonly locale: SupportedLocale;
  readonly voiceId: string;
  readonly codec: AudioCodec;
  readonly text: string;
  readonly idempotencyKey: string;
  readonly status: "completed" | "degraded_fallback";
  readonly degraded: boolean;
  readonly fallbackReason: string | null;
  readonly fallbackReceipt: DegradedFallbackReceipt | null;
  readonly vadAnalysis: VadAnalysisResult;
  readonly audioStream: SynthesizedAudioStreamResult | null;
  readonly voiceCommand: VoiceCommandParseResult | null;
  readonly createdAt: string;
}

export interface CloudEventData {
  readonly entity: typeof ENTITY_NAME;
  readonly contract: typeof CONTRACT_ID;
  readonly owner: typeof CONTRACT_OWNER;
  readonly featureId: typeof FEATURE_ID;
  readonly sessionId: string;
  readonly tenantId: string;
  readonly actorId: string;
  readonly mode: AudioSessionMode;
  readonly locale: SupportedLocale;
  readonly codec: AudioCodec;
  readonly degraded: boolean;
  readonly fallbackReason: string | null;
  readonly ttfaMs: number | null;
  readonly voiceCommandIntent: VoiceCommandIntentName | "unknown" | null;
  readonly vadSpeechDetected: boolean;
}

export interface CloudEventEnvelope {
  readonly specversion: "1.0";
  readonly id: string;
  readonly type: typeof CLOUD_EVENT_TYPE;
  readonly source: typeof ROUTE_PATH;
  readonly subject: string;
  readonly time: string;
  readonly datacontenttype: "application/json";
  readonly data: CloudEventData;
}

export interface IdempotencyEntry {
  readonly requestHash: string;
  readonly responsePayload: AudioSessionActionSuccessPayload;
}

export interface AudioSessionActionSuccessPayload {
  readonly ok: true;
  readonly contract: typeof CONTRACT_ID;
  readonly owner: typeof CONTRACT_OWNER;
  readonly entity: typeof ENTITY_NAME;
  readonly session: AudioMediaSessionRecord;
  readonly idempotencyReplay: boolean;
  readonly degraded: boolean;
  readonly fallbackReason: string | null;
  readonly eventId: string;
}

export interface AudioSessionErrorPayload {
  readonly ok: false;
  readonly code:
    | "SCHEMA_VALIDATION_ERROR"
    | "TENANT_ACCESS_DENIED"
    | "IDEMPOTENCY_CONFLICT"
    | "SESSION_NOT_FOUND"
    | "INVALID_JSON"
    | "METHOD_NOT_ALLOWED";
  readonly message: string;
  readonly details?: ReadonlyArray<string>;
}

export interface AudioMediaSessionStore {
  readonly saveSession: (record: AudioMediaSessionRecord) => void;
  readonly getSession: (
    sessionId: string
  ) => AudioMediaSessionRecord | undefined;
  readonly listByTenant: (
    tenantId: string
  ) => ReadonlyArray<AudioMediaSessionRecord>;
  readonly getIdempotencyRecord: (
    tenantId: string,
    idempotencyKey: string
  ) => IdempotencyEntry | undefined;
  readonly saveIdempotencyRecord: (
    tenantId: string,
    idempotencyKey: string,
    entry: IdempotencyEntry
  ) => void;
  readonly clear: () => void;
}

export interface AuthContext {
  readonly authenticatedTenantId: string | null;
  readonly authenticatedActorId: string | null;
  readonly allowedTenants?: ReadonlyArray<string>;
}

export interface VoiceMultimodalAdapterOptions {
  readonly store?: AudioMediaSessionStore;
  readonly upstreamR02Available?: boolean;
  readonly upstreamR10Available?: boolean;
  readonly onEmitEvent?: (event: CloudEventEnvelope) => void;
  readonly now?: () => Date;
}

export interface RemixRouteArgs {
  readonly request: Request;
}

export interface VoiceMultimodalAdapter {
  readonly store: AudioMediaSessionStore;
  readonly getEmittedEvents: () => ReadonlyArray<CloudEventEnvelope>;
  readonly clearEmittedEvents: () => void;
  readonly setUpstreamAvailability: (status: {
    readonly r02Tts?: boolean;
    readonly r10Asr?: boolean;
  }) => void;
  readonly handleActionRequest: (
    payload: unknown,
    auth: AuthContext,
    overrides?: {
      readonly upstreamR02Available?: boolean;
      readonly upstreamR10Available?: boolean;
    }
  ) => {
    readonly status: number;
    readonly body: AudioSessionActionSuccessPayload | AudioSessionErrorPayload;
    readonly headers: Readonly<Record<string, string>>;
  };
  readonly handleLoaderRequest: (
    params: {
      readonly tenantId: string | null;
      readonly sessionId: string | null;
    },
    auth: AuthContext
  ) => {
    readonly status: number;
    readonly body:
      | {
          readonly ok: true;
          readonly contract: typeof CONTRACT_ID;
          readonly entity: typeof ENTITY_NAME;
          readonly tenantId: string;
          readonly sessions?: ReadonlyArray<AudioMediaSessionRecord>;
          readonly session?: AudioMediaSessionRecord;
        }
      | AudioSessionErrorPayload;
    readonly headers: Readonly<Record<string, string>>;
  };
  readonly loader: (args: RemixRouteArgs) => Promise<Response>;
  readonly action: (args: RemixRouteArgs) => Promise<Response>;
}

const DEFAULT_FRAME_DURATION_MS = 30;
const DEFAULT_CHUNK_DURATION_MS = 40;
const MIN_CHUNK_DURATION_MS = 20;
const MAX_CHUNK_DURATION_MS = 200;
const MAX_TEXT_LENGTH = 4000;
const MAX_ID_LENGTH = 128;
const MAX_VAD_FRAMES = 10000;
const IDENTIFIER_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;

const isRecord = (value: unknown): value is Record<string, unknown> => {
  return typeof value === "object" && value !== null && !Array.isArray(value);
};

const isSupportedLocale = (value: unknown): value is SupportedLocale => {
  return (
    typeof value === "string" &&
    (SUPPORTED_LOCALES as ReadonlyArray<string>).includes(value)
  );
};

const isAudioSessionMode = (value: unknown): value is AudioSessionMode => {
  return (
    typeof value === "string" &&
    (AUDIO_SESSION_MODES as ReadonlyArray<string>).includes(value)
  );
};

const isAudioCodec = (value: unknown): value is AudioCodec => {
  return (
    typeof value === "string" &&
    (AUDIO_CODECS as ReadonlyArray<string>).includes(value)
  );
};

const isUnitIntervalNumber = (value: unknown): value is number => {
  return (
    typeof value === "number" &&
    Number.isFinite(value) &&
    value >= 0 &&
    value <= 1
  );
};

const normalizeVadFrames = (
  rawFrames: unknown,
  errors: Array<string>
): ReadonlyArray<NormalizedVadFrame> => {
  if (rawFrames === undefined) {
    return [];
  }

  if (!Array.isArray(rawFrames)) {
    errors.push(
      "vadFrames must be an array of frame probabilities or frame objects"
    );
    return [];
  }

  if (rawFrames.length > MAX_VAD_FRAMES) {
    errors.push(`vadFrames exceeds maximum length of ${MAX_VAD_FRAMES}`);
    return [];
  }

  const normalized: Array<NormalizedVadFrame> = [];

  for (let i = 0; i < rawFrames.length; i += 1) {
    const item: unknown = rawFrames[i];
    if (isUnitIntervalNumber(item)) {
      normalized.push({
        index: i,
        energy: item,
        speechProbability: item,
        timestampMs: i * DEFAULT_FRAME_DURATION_MS,
      });
    } else if (isRecord(item)) {
      const energy = item["energy"];
      const speechProbability = item["speechProbability"];
      const timestampMs = item["timestampMs"];

      if (!isUnitIntervalNumber(energy)) {
        errors.push(
          `vadFrames[${i}].energy must be a finite number between 0 and 1`
        );
        continue;
      }

      if (!isUnitIntervalNumber(speechProbability)) {
        errors.push(
          `vadFrames[${i}].speechProbability must be a finite number between 0 and 1`
        );
        continue;
      }

      if (
        timestampMs !== undefined &&
        (typeof timestampMs !== "number" ||
          !Number.isFinite(timestampMs) ||
          timestampMs < 0)
      ) {
        errors.push(
          `vadFrames[${i}].timestampMs must be a non-negative finite number`
        );
        continue;
      }

      normalized.push({
        index: i,
        energy,
        speechProbability,
        timestampMs:
          typeof timestampMs === "number"
            ? timestampMs
            : i * DEFAULT_FRAME_DURATION_MS,
      });
    } else {
      errors.push(
        `vadFrames[${i}] must be a number in [0, 1] or an object with energy and speechProbability`
      );
    }
  }

  return normalized;
};

export const validateAudioTtsContractRequest = (
  input: unknown
): SchemaValidationResult => {
  if (!isRecord(input)) {
    return {
      ok: false,
      code: "SCHEMA_VALIDATION_ERROR",
      errors: ["Request body must be a JSON object"],
    };
  }

  const errors: Array<string> = [];

  const rawTenantId = input["tenantId"];
  const tenantId = typeof rawTenantId === "string" ? rawTenantId.trim() : "";
  if (
    tenantId.length === 0 ||
    tenantId.length > MAX_ID_LENGTH ||
    !IDENTIFIER_PATTERN.test(tenantId)
  ) {
    errors.push(
      "tenantId must be a non-empty identifier (1-128 chars, alphanumeric/._:-)"
    );
  }

  const rawActorId = input["actorId"];
  const actorId = typeof rawActorId === "string" ? rawActorId.trim() : "";
  if (
    actorId.length === 0 ||
    actorId.length > MAX_ID_LENGTH ||
    !IDENTIFIER_PATTERN.test(actorId)
  ) {
    errors.push(
      "actorId must be a non-empty identifier (1-128 chars, alphanumeric/._:-)"
    );
  }

  const rawMode = input["mode"];
  if (!isAudioSessionMode(rawMode)) {
    errors.push(`mode must be one of: ${AUDIO_SESSION_MODES.join(", ")}`);
  }

  const rawLocale = input["locale"];
  if (!isSupportedLocale(rawLocale)) {
    errors.push(`locale must be one of: ${SUPPORTED_LOCALES.join(", ")}`);
  }

  const rawVoiceId = input["voiceId"];
  const voiceId = typeof rawVoiceId === "string" ? rawVoiceId.trim() : "";
  if (
    voiceId.length === 0 ||
    voiceId.length > MAX_ID_LENGTH ||
    !IDENTIFIER_PATTERN.test(voiceId)
  ) {
    errors.push(
      "voiceId must be a non-empty identifier (1-128 chars, alphanumeric/._:-)"
    );
  }

  const rawCodec = input["codec"];
  if (!isAudioCodec(rawCodec)) {
    errors.push(`codec must be one of: ${AUDIO_CODECS.join(", ")}`);
  }

  const rawText = input["text"];
  const text = typeof rawText === "string" ? rawText.trim() : "";
  if (text.length === 0 || text.length > MAX_TEXT_LENGTH) {
    errors.push(
      `text must be a non-empty string up to ${MAX_TEXT_LENGTH} characters`
    );
  }

  const rawIdempotencyKey = input["idempotencyKey"];
  const idempotencyKey =
    typeof rawIdempotencyKey === "string" ? rawIdempotencyKey.trim() : "";
  if (
    idempotencyKey.length < 3 ||
    idempotencyKey.length > MAX_ID_LENGTH ||
    !IDENTIFIER_PATTERN.test(idempotencyKey)
  ) {
    errors.push(
      "idempotencyKey must be a valid identifier between 3 and 128 characters"
    );
  }

  const rawChunkDurationMs = input["chunkDurationMs"];
  let chunkDurationMs = DEFAULT_CHUNK_DURATION_MS;
  if (rawChunkDurationMs !== undefined) {
    if (
      typeof rawChunkDurationMs !== "number" ||
      !Number.isInteger(rawChunkDurationMs) ||
      rawChunkDurationMs < MIN_CHUNK_DURATION_MS ||
      rawChunkDurationMs > MAX_CHUNK_DURATION_MS
    ) {
      errors.push(
        `chunkDurationMs must be an integer between ${MIN_CHUNK_DURATION_MS} and ${MAX_CHUNK_DURATION_MS}`
      );
    } else {
      chunkDurationMs = rawChunkDurationMs;
    }
  }

  const vadFrames = normalizeVadFrames(input["vadFrames"], errors);

  if (
    errors.length > 0 ||
    !isAudioSessionMode(rawMode) ||
    !isSupportedLocale(rawLocale) ||
    !isAudioCodec(rawCodec)
  ) {
    return {
      ok: false,
      code: "SCHEMA_VALIDATION_ERROR",
      errors,
    };
  }

  return {
    ok: true,
    value: {
      tenantId,
      actorId,
      mode: rawMode,
      locale: rawLocale,
      voiceId,
      codec: rawCodec,
      text,
      vadFrames,
      idempotencyKey,
      chunkDurationMs,
    },
  };
};

export const detectVadSpeechEndpoints = (
  frames: ReadonlyArray<VadFrameInput>,
  options?: VadOptions
): VadAnalysisResult => {
  const speechThreshold = options?.speechThreshold ?? 0.5;
  const silenceThreshold = options?.silenceThreshold ?? 0.35;
  const frameDurationMs = options?.frameDurationMs ?? DEFAULT_FRAME_DURATION_MS;
  const minSpeechFrames = options?.minSpeechFrames ?? 2;
  const minSilenceFrames = options?.minSilenceFrames ?? 2;

  const normalized: Array<NormalizedVadFrame> = frames.map((frame, index) => {
    if (typeof frame === "number") {
      const clamped = Math.max(
        0,
        Math.min(1, Number.isFinite(frame) ? frame : 0)
      );
      return {
        index,
        energy: clamped,
        speechProbability: clamped,
        timestampMs: index * frameDurationMs,
      };
    }

    const energy = Math.max(
      0,
      Math.min(1, Number.isFinite(frame.energy) ? frame.energy : 0)
    );
    const speechProbability = Math.max(
      0,
      Math.min(
        1,
        Number.isFinite(frame.speechProbability) ? frame.speechProbability : 0
      )
    );
    return {
      index,
      energy,
      speechProbability,
      timestampMs: frame.timestampMs ?? index * frameDurationMs,
    };
  });

  const segments: Array<VadSpeechSegment> = [];
  let inSpeech = false;
  let candidateStart = -1;
  let consecutiveSpeech = 0;
  let consecutiveSilence = 0;

  const finalizeSegment = (startIdx: number, endIdx: number): void => {
    if (endIdx < startIdx) {
      return;
    }

    let peakProbability = 0;
    let energySum = 0;
    const count = endIdx - startIdx + 1;

    for (let idx = startIdx; idx <= endIdx; idx += 1) {
      const current = normalized[idx];
      if (current === undefined) {
        continue;
      }
      if (current.speechProbability > peakProbability) {
        peakProbability = current.speechProbability;
      }
      energySum += current.energy;
    }

    const startMs = startIdx * frameDurationMs;
    const endMs = (endIdx + 1) * frameDurationMs;

    segments.push({
      startFrame: startIdx,
      endFrame: endIdx,
      startMs,
      endMs,
      durationMs: endMs - startMs,
      peakProbability: Number(peakProbability.toFixed(4)),
      meanEnergy: Number((energySum / count).toFixed(4)),
    });
  };

  for (let i = 0; i < normalized.length; i += 1) {
    const frame = normalized[i];
    if (frame === undefined) {
      continue;
    }

    const score = frame.speechProbability * 0.7 + frame.energy * 0.3;

    if (!inSpeech) {
      if (score >= speechThreshold) {
        if (candidateStart === -1) {
          candidateStart = i;
        }
        consecutiveSpeech += 1;
        if (consecutiveSpeech >= minSpeechFrames) {
          inSpeech = true;
          consecutiveSilence = 0;
        }
      } else {
        candidateStart = -1;
        consecutiveSpeech = 0;
      }
    } else if (score < silenceThreshold) {
      consecutiveSilence += 1;
      if (consecutiveSilence >= minSilenceFrames) {
        const speechEnd = i - consecutiveSilence;
        finalizeSegment(candidateStart, speechEnd);
        inSpeech = false;
        candidateStart = -1;
        consecutiveSpeech = 0;
        consecutiveSilence = 0;
      }
    } else {
      consecutiveSilence = 0;
    }
  }

  if (inSpeech && candidateStart !== -1) {
    const speechEnd = normalized.length - 1 - consecutiveSilence;
    finalizeSegment(candidateStart, Math.max(candidateStart, speechEnd));
  }

  const totalSpeechMs = segments.reduce((acc, seg) => {
    return acc + seg.durationMs;
  }, 0);
  const totalAudioMs = normalized.length * frameDurationMs;
  const speechRatio =
    totalAudioMs > 0 ? Number((totalSpeechMs / totalAudioMs).toFixed(4)) : 0;

  return {
    frameCount: normalized.length,
    frameDurationMs,
    speechDetected: segments.length > 0,
    segments,
    totalSpeechMs,
    speechRatio,
  };
};

export const streamSynthesizedAudioChunks = (
  input: SynthesizedAudioStreamInput
): SynthesizedAudioStreamResult => {
  const startTime = performance.now();
  const chunkDurationMs = input.chunkDurationMs ?? DEFAULT_CHUNK_DURATION_MS;
  const sampleRateHz: 16000 | 24000 =
    input.codec === "pcm_16khz" ? 16000 : 24000;

  const bytesPerChunk =
    input.codec === "pcm_16khz"
      ? Math.round((sampleRateHz * 2 * chunkDurationMs) / 1000)
      : Math.max(32, Math.round((24000 / 8) * (chunkDurationMs / 1000)));

  const wordCount = input.text
    .trim()
    .split(/\s+/)
    .filter((token) => {
      return token.length > 0;
    }).length;
  const estimatedDurationMs = Math.max(
    chunkDurationMs,
    Math.min(12000, wordCount * 320)
  );
  const chunkCount = Math.max(
    1,
    Math.ceil(estimatedDurationMs / chunkDurationMs)
  );

  const chunks: Array<AudioStreamChunk> = [];
  let ttfaMs = 0;
  let totalBytes = 0;

  for (let seq = 0; seq < chunkCount; seq += 1) {
    const digest = createHash("sha256")
      .update(
        `${input.locale}|${input.voiceId}|${input.codec}|${input.text}|${seq}`
      )
      .digest();

    const buffer = Buffer.allocUnsafe(bytesPerChunk);
    for (let offset = 0; offset < bytesPerChunk; offset += digest.length) {
      const remaining = bytesPerChunk - offset;
      const copyLen = Math.min(digest.length, remaining);
      digest.copy(buffer, offset, 0, copyLen);
    }

    const chunk: AudioStreamChunk = {
      sequence: seq,
      timestampMs: seq * chunkDurationMs,
      durationMs: chunkDurationMs,
      byteLength: bytesPerChunk,
      payloadBase64: buffer.toString("base64"),
      isFinal: seq === chunkCount - 1,
    };

    if (seq === 0) {
      ttfaMs = Number((performance.now() - startTime).toFixed(3));
    }

    chunks.push(chunk);
    totalBytes += bytesPerChunk;
  }

  return {
    codec: input.codec,
    sampleRateHz,
    channels: 1,
    chunkDurationMs,
    chunks,
    totalBytes,
    totalDurationMs: chunkCount * chunkDurationMs,
    ttfaMs,
    slaTargetMs: TTFA_SLA_MS,
    slaMet: ttfaMs < TTFA_SLA_MS,
  };
};

const extractSectionType = (normalized: string): string => {
  const knownTypes = [
    "hero",
    "pricing",
    "footer",
    "header",
    "testimonials",
    "features",
    "contact",
    "faq",
    "gallery",
    "cta",
  ];

  for (const sectionType of knownTypes) {
    if (normalized.includes(sectionType)) {
      return sectionType;
    }
  }

  return "generic";
};

const extractThemeColor = (normalized: string): string | null => {
  const hexMatch = /#([0-9a-f]{6}|[0-9a-f]{3})\b/i.exec(normalized);
  if (hexMatch !== null) {
    return hexMatch[0].toLowerCase();
  }

  const namedColors = [
    "blue",
    "indigo",
    "emerald",
    "green",
    "red",
    "amber",
    "purple",
    "violet",
    "slate",
    "teal",
    "orange",
  ];
  for (const color of namedColors) {
    if (normalized.includes(color)) {
      return color;
    }
  }

  return null;
};

export const parseVoiceCommandIntent = (
  utterance: string,
  locale: SupportedLocale
): VoiceCommandParseResult => {
  const trimmed = utterance.trim();
  const normalized = trimmed.toLowerCase();

  const undoPattern =
    /\b(undo|revert|rollback|go back|deshacer|annuler)\b|अंडू|वापस|rückgängig|元に戻す|আনডু/i;
  if (undoPattern.test(normalized)) {
    const stepsMatch = /\b(\d+)\b/.exec(normalized);
    const steps =
      stepsMatch !== null && stepsMatch[1] !== undefined
        ? Math.max(1, Math.min(20, Number.parseInt(stepsMatch[1], 10)))
        : 1;

    return {
      matched: true,
      intent: "undo",
      confidence: 0.96,
      parameters: { steps },
      rawUtterance: trimmed,
      locale,
    };
  }

  const publishPattern =
    /\b(publish|deploy|go live|publicar|publier)\b|पब्लिश|प्रकाशित|veröffentlichen|公開|পাবলিশ/i;
  if (publishPattern.test(normalized)) {
    const isStaging = /\b(staging|preview|draft|test)\b/i.test(normalized);
    return {
      matched: true,
      intent: "publish_site",
      confidence: 0.95,
      parameters: {
        environment: isStaging ? "staging" : "production",
        purgeCache: true,
      },
      rawUtterance: trimmed,
      locale,
    };
  }

  const themePattern =
    /\b(theme|dark mode|light mode|color scheme|palette|tema|thème|thema)\b|थीम|テーマ|থিম/i;
  if (themePattern.test(normalized)) {
    const mode = /\b(dark|डार्क|oscuro|sombre|dunkel|ダーク)\b/i.test(normalized)
      ? "dark"
      : /\b(light|लाइट|claro|clair|hell|ライト)\b/i.test(normalized)
        ? "light"
        : "system";
    const primaryColor = extractThemeColor(normalized);
    const parameters: Record<string, string | number | boolean> = {
      colorMode: mode,
    };
    if (primaryColor !== null) {
      parameters["primaryColor"] = primaryColor;
    }

    return {
      matched: true,
      intent: "update_theme",
      confidence: 0.93,
      parameters,
      rawUtterance: trimmed,
      locale,
    };
  }

  const createSectionPattern =
    /\b(create|add|insert|new|build|crear|créer|erstellen)\b.*\b(section|block|banner|hero|pricing|footer|sección|abschnitt)\b|सेक्शन|セクション|সেকশন/i;
  if (createSectionPattern.test(normalized)) {
    const sectionType = extractSectionType(normalized);
    return {
      matched: true,
      intent: "create_section",
      confidence: 0.94,
      parameters: {
        sectionType,
        position: normalized.includes("top") ? "top" : "bottom",
      },
      rawUtterance: trimmed,
      locale,
    };
  }

  return {
    matched: false,
    intent: "unknown",
    confidence: 0,
    parameters: {},
    rawUtterance: trimmed,
    locale,
  };
};

const escapeXml = (raw: string): string => {
  return raw
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
};

export const buildDegradedFallbackReceipt = (
  request: ValidatedAudioSessionRequest,
  timestampIso: string
): DegradedFallbackReceipt => {
  const escapedText = escapeXml(request.text);
  const ssml = `<speak xml:lang="${request.locale}"><voice name="${escapeXml(request.voiceId)}">${escapedText}</voice></speak>`;

  return {
    format: "ssml_text_only",
    ssml,
    plainText: request.text,
    locale: request.locale,
    voiceId: request.voiceId,
    fallbackGeneratedAt: timestampIso,
  };
};

const computeRequestHash = (request: ValidatedAudioSessionRequest): string => {
  const canonical = JSON.stringify({
    tenantId: request.tenantId,
    actorId: request.actorId,
    mode: request.mode,
    locale: request.locale,
    voiceId: request.voiceId,
    codec: request.codec,
    text: request.text,
    vadFrames: request.vadFrames,
    chunkDurationMs: request.chunkDurationMs,
  });

  return createHash("sha256").update(canonical).digest("hex");
};

const isTenantAuthorized = (
  targetTenantId: string,
  auth: AuthContext
): boolean => {
  if (
    auth.authenticatedTenantId === null ||
    auth.authenticatedTenantId.length === 0
  ) {
    return false;
  }

  if (auth.authenticatedTenantId === targetTenantId) {
    return true;
  }

  if (
    auth.allowedTenants !== undefined &&
    auth.allowedTenants.includes(targetTenantId)
  ) {
    return true;
  }

  return false;
};

export const createAudioMediaSessionStore = (): AudioMediaSessionStore => {
  const sessions = new Map<string, AudioMediaSessionRecord>();
  const idempotencyRecords = new Map<string, IdempotencyEntry>();

  const makeIdempotencyCompositeKey = (
    tenantId: string,
    idempotencyKey: string
  ): string => {
    return `${tenantId}::${idempotencyKey}`;
  };

  return {
    saveSession: (record: AudioMediaSessionRecord): void => {
      sessions.set(record.sessionId, record);
    },
    getSession: (sessionId: string): AudioMediaSessionRecord | undefined => {
      return sessions.get(sessionId);
    },
    listByTenant: (
      tenantId: string
    ): ReadonlyArray<AudioMediaSessionRecord> => {
      const matching: Array<AudioMediaSessionRecord> = [];
      for (const record of sessions.values()) {
        if (record.tenantId === tenantId) {
          matching.push(record);
        }
      }
      return matching;
    },
    getIdempotencyRecord: (
      tenantId: string,
      idempotencyKey: string
    ): IdempotencyEntry | undefined => {
      return idempotencyRecords.get(
        makeIdempotencyCompositeKey(tenantId, idempotencyKey)
      );
    },
    saveIdempotencyRecord: (
      tenantId: string,
      idempotencyKey: string,
      entry: IdempotencyEntry
    ): void => {
      idempotencyRecords.set(
        makeIdempotencyCompositeKey(tenantId, idempotencyKey),
        entry
      );
    },
    clear: (): void => {
      sessions.clear();
      idempotencyRecords.clear();
    },
  };
};

const extractAuthFromRequest = (request: Request): AuthContext => {
  const tenantHeader = request.headers.get("x-tenant-id")?.trim() ?? null;
  const actorHeader = request.headers.get("x-actor-id")?.trim() ?? null;
  const allowedHeader = request.headers.get("x-allowed-tenants")?.trim();
  const allowedTenants =
    allowedHeader !== undefined && allowedHeader.length > 0
      ? allowedHeader
          .split(",")
          .map((item) => {
            return item.trim();
          })
          .filter((item) => {
            return item.length > 0;
          })
      : undefined;

  return {
    authenticatedTenantId:
      tenantHeader !== null && tenantHeader.length > 0 ? tenantHeader : null,
    authenticatedActorId:
      actorHeader !== null && actorHeader.length > 0 ? actorHeader : null,
    allowedTenants,
  };
};

const buildJsonResponse = (
  body: unknown,
  status: number,
  extraHeaders?: Readonly<Record<string, string>>
): Response => {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "x-contract-id": CONTRACT_ID,
      "x-contract-owner": CONTRACT_OWNER,
      ...(extraHeaders ?? {}),
    },
  });
};

export const createVoiceMultimodalAdapter = (
  options?: VoiceMultimodalAdapterOptions
): VoiceMultimodalAdapter => {
  const store = options?.store ?? createAudioMediaSessionStore();
  let upstreamR02Available = options?.upstreamR02Available ?? true;
  let upstreamR10Available = options?.upstreamR10Available ?? true;
  const emittedEvents: Array<CloudEventEnvelope> = [];
  const getNow = options?.now ?? (() => new Date());

  const emitCloudEvent = (
    session: AudioMediaSessionRecord
  ): CloudEventEnvelope => {
    const event: CloudEventEnvelope = {
      specversion: "1.0",
      id: `evt_${randomUUID()}`,
      type: CLOUD_EVENT_TYPE,
      source: ROUTE_PATH,
      subject: session.sessionId,
      time: getNow().toISOString(),
      datacontenttype: "application/json",
      data: {
        entity: ENTITY_NAME,
        contract: CONTRACT_ID,
        owner: CONTRACT_OWNER,
        featureId: FEATURE_ID,
        sessionId: session.sessionId,
        tenantId: session.tenantId,
        actorId: session.actorId,
        mode: session.mode,
        locale: session.locale,
        codec: session.codec,
        degraded: session.degraded,
        fallbackReason: session.fallbackReason,
        ttfaMs: session.audioStream?.ttfaMs ?? null,
        voiceCommandIntent: session.voiceCommand?.intent ?? null,
        vadSpeechDetected: session.vadAnalysis.speechDetected,
      },
    };

    emittedEvents.push(event);
    if (options?.onEmitEvent !== undefined) {
      options.onEmitEvent(event);
    }
    return event;
  };

  const handleActionRequest: VoiceMultimodalAdapter["handleActionRequest"] = (
    payload,
    auth,
    overrides
  ) => {
    const validation = validateAudioTtsContractRequest(payload);
    if (!validation.ok) {
      return {
        status: 400,
        body: {
          ok: false,
          code: "SCHEMA_VALIDATION_ERROR",
          message: `Request failed ${CONTRACT_ID} (${CONTRACT_OWNER}) schema validation`,
          details: validation.errors,
        },
        headers: {},
      };
    }

    const req = validation.value;

    if (!isTenantAuthorized(req.tenantId, auth)) {
      return {
        status: 403,
        body: {
          ok: false,
          code: "TENANT_ACCESS_DENIED",
          message: `Actor is not authorized to access tenant '${req.tenantId}'`,
        },
        headers: {},
      };
    }

    const requestHash = computeRequestHash(req);
    const existingIdempotency = store.getIdempotencyRecord(
      req.tenantId,
      req.idempotencyKey
    );

    if (existingIdempotency !== undefined) {
      if (existingIdempotency.requestHash !== requestHash) {
        return {
          status: 409,
          body: {
            ok: false,
            code: "IDEMPOTENCY_CONFLICT",
            message: `Idempotency key '${req.idempotencyKey}' was already used with a different payload`,
          },
          headers: {},
        };
      }

      return {
        status: 200,
        body: {
          ...existingIdempotency.responsePayload,
          idempotencyReplay: true,
        },
        headers: {
          "x-idempotency-replay": "true",
        },
      };
    }

    const vadAnalysis = detectVadSpeechEndpoints(req.vadFrames);
    const createdAt = getNow().toISOString();
    const sessionId = `aud_${randomUUID()}`;

    const r02Up = overrides?.upstreamR02Available ?? upstreamR02Available;
    const r10Up = overrides?.upstreamR10Available ?? upstreamR10Available;
    const isDegraded =
      (req.mode === "tts" && !r02Up) ||
      (req.mode === "voice_command" && !r10Up);

    let fallbackReason: string | null = null;
    let fallbackReceipt: DegradedFallbackReceipt | null = null;
    let audioStream: SynthesizedAudioStreamResult | null = null;
    let voiceCommand: VoiceCommandParseResult | null = null;

    if (isDegraded) {
      fallbackReason =
        req.mode === "tts"
          ? "R02_TTS_UPSTREAM_UNAVAILABLE"
          : "R10_ASR_UPSTREAM_UNAVAILABLE";
      fallbackReceipt = buildDegradedFallbackReceipt(req, createdAt);
    } else if (req.mode === "tts") {
      audioStream = streamSynthesizedAudioChunks({
        text: req.text,
        locale: req.locale,
        voiceId: req.voiceId,
        codec: req.codec,
        chunkDurationMs: req.chunkDurationMs,
      });
    } else {
      voiceCommand = parseVoiceCommandIntent(req.text, req.locale);
      audioStream = streamSynthesizedAudioChunks({
        text: voiceCommand.matched
          ? `Confirmed ${voiceCommand.intent}`
          : req.text,
        locale: req.locale,
        voiceId: req.voiceId,
        codec: req.codec,
        chunkDurationMs: req.chunkDurationMs,
      });
    }

    const session: AudioMediaSessionRecord = {
      sessionId,
      entity: ENTITY_NAME,
      contract: CONTRACT_ID,
      owner: CONTRACT_OWNER,
      tenantId: req.tenantId,
      actorId: req.actorId,
      mode: req.mode,
      locale: req.locale,
      voiceId: req.voiceId,
      codec: req.codec,
      text: req.text,
      idempotencyKey: req.idempotencyKey,
      status: isDegraded ? "degraded_fallback" : "completed",
      degraded: isDegraded,
      fallbackReason,
      fallbackReceipt,
      vadAnalysis,
      audioStream,
      voiceCommand,
      createdAt,
    };

    store.saveSession(session);
    const emittedEvent = emitCloudEvent(session);

    const responsePayload: AudioSessionActionSuccessPayload = {
      ok: true,
      contract: CONTRACT_ID,
      owner: CONTRACT_OWNER,
      entity: ENTITY_NAME,
      session,
      idempotencyReplay: false,
      degraded: isDegraded,
      fallbackReason,
      eventId: emittedEvent.id,
    };

    store.saveIdempotencyRecord(req.tenantId, req.idempotencyKey, {
      requestHash,
      responsePayload,
    });

    const headers: Record<string, string> = {
      "x-event-id": emittedEvent.id,
    };
    if (isDegraded) {
      headers["x-r05-degraded"] = "true";
    }
    if (audioStream !== null) {
      headers["x-ttfa-ms"] = String(audioStream.ttfaMs);
    }

    return {
      status: 201,
      body: responsePayload,
      headers,
    };
  };

  const handleLoaderRequest: VoiceMultimodalAdapter["handleLoaderRequest"] = (
    params,
    auth
  ) => {
    const requestedTenantId =
      params.tenantId !== null && params.tenantId.trim().length > 0
        ? params.tenantId.trim()
        : auth.authenticatedTenantId;

    if (
      requestedTenantId === null ||
      !isTenantAuthorized(requestedTenantId, auth)
    ) {
      return {
        status: 403,
        body: {
          ok: false,
          code: "TENANT_ACCESS_DENIED",
          message: "Tenant access denied for audio media sessions lookup",
        },
        headers: {},
      };
    }

    if (params.sessionId !== null && params.sessionId.trim().length > 0) {
      const session = store.getSession(params.sessionId.trim());
      if (session === undefined) {
        return {
          status: 404,
          body: {
            ok: false,
            code: "SESSION_NOT_FOUND",
            message: `Audio session '${params.sessionId.trim()}' was not found`,
          },
          headers: {},
        };
      }

      if (
        !isTenantAuthorized(session.tenantId, auth) ||
        session.tenantId !== requestedTenantId
      ) {
        return {
          status: 403,
          body: {
            ok: false,
            code: "TENANT_ACCESS_DENIED",
            message: `Cross-tenant access denied for session '${session.sessionId}'`,
          },
          headers: {},
        };
      }

      return {
        status: 200,
        body: {
          ok: true,
          contract: CONTRACT_ID,
          entity: ENTITY_NAME,
          tenantId: requestedTenantId,
          session,
        },
        headers: {},
      };
    }

    return {
      status: 200,
      body: {
        ok: true,
        contract: CONTRACT_ID,
        entity: ENTITY_NAME,
        tenantId: requestedTenantId,
        sessions: store.listByTenant(requestedTenantId),
      },
      headers: {},
    };
  };

  const loader = async ({ request }: RemixRouteArgs): Promise<Response> => {
    if (request.method.toUpperCase() !== "GET") {
      return buildJsonResponse(
        {
          ok: false,
          code: "METHOD_NOT_ALLOWED",
          message: "Only GET is supported on loader",
        } satisfies AudioSessionErrorPayload,
        405
      );
    }

    const url = new URL(request.url);
    const auth = extractAuthFromRequest(request);
    const result = handleLoaderRequest(
      {
        tenantId: url.searchParams.get("tenantId"),
        sessionId: url.searchParams.get("sessionId"),
      },
      auth
    );

    return buildJsonResponse(result.body, result.status, result.headers);
  };

  const action = async ({ request }: RemixRouteArgs): Promise<Response> => {
    if (request.method.toUpperCase() !== "POST") {
      return buildJsonResponse(
        {
          ok: false,
          code: "METHOD_NOT_ALLOWED",
          message: "Only POST is supported on action",
        } satisfies AudioSessionErrorPayload,
        405
      );
    }

    let payload: unknown;
    try {
      payload = await request.json();
    } catch {
      return buildJsonResponse(
        {
          ok: false,
          code: "INVALID_JSON",
          message: "Request body must contain valid JSON",
        } satisfies AudioSessionErrorPayload,
        400
      );
    }

    const auth = extractAuthFromRequest(request);
    const r02Header = request.headers
      .get("x-upstream-tts-status")
      ?.toLowerCase();
    const r10Header = request.headers
      .get("x-upstream-asr-status")
      ?.toLowerCase();

    const result = handleActionRequest(payload, auth, {
      upstreamR02Available:
        r02Header === "unavailable"
          ? false
          : r02Header === "available"
            ? true
            : undefined,
      upstreamR10Available:
        r10Header === "unavailable"
          ? false
          : r10Header === "available"
            ? true
            : undefined,
    });

    return buildJsonResponse(result.body, result.status, result.headers);
  };

  return {
    store,
    getEmittedEvents: (): ReadonlyArray<CloudEventEnvelope> => {
      return [...emittedEvents];
    },
    clearEmittedEvents: (): void => {
      emittedEvents.length = 0;
    },
    setUpstreamAvailability: (status): void => {
      if (status.r02Tts !== undefined) {
        upstreamR02Available = status.r02Tts;
      }
      if (status.r10Asr !== undefined) {
        upstreamR10Available = status.r10Asr;
      }
    },
    handleActionRequest,
    handleLoaderRequest,
    loader,
    action,
  };
};

export const defaultVoiceMultimodalAdapter: VoiceMultimodalAdapter =
  createVoiceMultimodalAdapter();

export const loader = async (args: RemixRouteArgs): Promise<Response> => {
  return defaultVoiceMultimodalAdapter.loader(args);
};

export const action = async (args: RemixRouteArgs): Promise<Response> => {
  return defaultVoiceMultimodalAdapter.action(args);
};
