import { beforeEach, describe, expect, it } from "vitest";
import {
  CLOUD_EVENT_TYPE,
  CONTRACT_ID,
  CONTRACT_OWNER,
  ENTITY_NAME,
  ROUTE_PATH,
  SUPPORTED_LOCALES,
  TTFA_SLA_MS,
  createVoiceMultimodalAdapter,
  defaultVoiceMultimodalAdapter,
  detectVadSpeechEndpoints,
  parseVoiceCommandIntent,
  streamSynthesizedAudioChunks,
  validateAudioTtsContractRequest,
} from "../index";
import type {
  AudioSessionActionSuccessPayload,
  AudioSessionErrorPayload,
  CloudEventEnvelope,
  SupportedLocale,
} from "../index";
import {
  action as routeAction,
  loader as routeLoader,
} from "../../../apps/builder/app/routes/api.v2.rj_webstudio.r02-multilingual-tts-r10-voice-command-mode";

const buildValidTtsPayload = (
  overrides?: Readonly<Record<string, unknown>>
): Record<string, unknown> => {
  return {
    tenantId: "tenant_alpha",
    actorId: "actor_01",
    mode: "tts",
    locale: "en",
    voiceId: "r02-en-neural-01",
    codec: "pcm_16khz",
    text: "Welcome to RJ Webstudio multimodal voice synthesis.",
    vadFrames: [0.05, 0.1, 0.78, 0.85, 0.91, 0.62, 0.12, 0.08],
    idempotencyKey: "idem_tts_001",
    ...overrides,
  };
};

describe("R05-F29: R02 Multilingual TTS & R10 Voice Command Mode", () => {
  beforeEach(() => {
    defaultVoiceMultimodalAdapter.store.clear();
    defaultVoiceMultimodalAdapter.clearEmittedEvents();
    defaultVoiceMultimodalAdapter.setUpstreamAvailability({
      r02Tts: true,
      r10Asr: true,
    });
  });

  describe("OWN-09 (contracts.audio.tts.http.v1) schema validation", () => {
    it("accepts valid multilingual TTS requests across all 7 locales", () => {
      for (const locale of SUPPORTED_LOCALES) {
        const result = validateAudioTtsContractRequest(
          buildValidTtsPayload({
            locale,
            codec: locale === "ja" ? "opus_24khz" : "pcm_16khz",
            idempotencyKey: `idem_locale_${locale}`,
          })
        );

        expect(result.ok).toBe(true);
        if (result.ok) {
          expect(result.value.locale).toBe(locale);
          expect(result.value.vadFrames.length).toBe(8);
        }
      }
    });

    it("rejects non-object bodies, unsupported locales/codecs, and out-of-range VAD frames", () => {
      const nonObject = validateAudioTtsContractRequest("invalid");
      expect(nonObject.ok).toBe(false);

      const badPayload = validateAudioTtsContractRequest({
        tenantId: "",
        actorId: " ",
        mode: "invalid_mode",
        locale: "pt",
        voiceId: "",
        codec: "mp3_128k",
        text: "",
        vadFrames: [0.4, 1.5, -0.2, "bad"],
        idempotencyKey: "x",
        chunkDurationMs: 5,
      });

      expect(badPayload.ok).toBe(false);
      if (!badPayload.ok) {
        expect(badPayload.code).toBe("SCHEMA_VALIDATION_ERROR");
        expect(badPayload.errors.length).toBeGreaterThanOrEqual(8);
      }
    });
  });

  describe("Silero-style VAD endpointing (detectVadSpeechEndpoints)", () => {
    it("identifies multiple speech onset and offset segments from frame probabilities", () => {
      const frames = [
        0.04, 0.09, 0.65, 0.82, 0.9, 0.74, 0.2, 0.15, 0.1, 0.68, 0.88, 0.77,
        0.18, 0.05,
      ];
      const analysis = detectVadSpeechEndpoints(frames, {
        frameDurationMs: 30,
      });

      expect(analysis.speechDetected).toBe(true);
      expect(analysis.frameCount).toBe(14);
      expect(analysis.segments.length).toBe(2);

      const firstSegment = analysis.segments[0];
      const secondSegment = analysis.segments[1];
      expect(firstSegment).toBeDefined();
      expect(secondSegment).toBeDefined();

      if (firstSegment !== undefined && secondSegment !== undefined) {
        expect(firstSegment.startFrame).toBe(2);
        expect(firstSegment.endFrame).toBe(5);
        expect(firstSegment.startMs).toBe(60);
        expect(firstSegment.endMs).toBe(180);
        expect(firstSegment.durationMs).toBe(120);

        expect(secondSegment.startFrame).toBe(9);
        expect(secondSegment.endFrame).toBe(11);
        expect(secondSegment.durationMs).toBe(90);
      }

      expect(analysis.totalSpeechMs).toBe(210);
      expect(analysis.speechRatio).toBeGreaterThan(0.4);
    });

    it("supports structured energy + speechProbability frame objects and silence-only inputs", () => {
      const structured = detectVadSpeechEndpoints([
        { energy: 0.1, speechProbability: 0.1 },
        { energy: 0.75, speechProbability: 0.85 },
        { energy: 0.8, speechProbability: 0.92 },
        { energy: 0.7, speechProbability: 0.81 },
      ]);
      expect(structured.speechDetected).toBe(true);
      expect(structured.segments.length).toBe(1);
      expect(structured.segments[0]?.startFrame).toBe(1);
      expect(structured.segments[0]?.endFrame).toBe(3);

      const silent = detectVadSpeechEndpoints([0.05, 0.12, 0.2, 0.18, 0.04]);
      expect(silent.speechDetected).toBe(false);
      expect(silent.segments.length).toBe(0);
      expect(silent.totalSpeechMs).toBe(0);
    });
  });

  describe("Streaming PCM/Opus chunker & < 220ms TTFA SLA benchmark", () => {
    it("streams deterministic PCM 16kHz and Opus 24kHz chunks within < 220ms TTFA SLA", () => {
      const pcmStream = streamSynthesizedAudioChunks({
        text: "Build a responsive hero section with dark mode enabled.",
        locale: "en",
        voiceId: "r02-en-neural-01",
        codec: "pcm_16khz",
        chunkDurationMs: 40,
      });

      expect(pcmStream.codec).toBe("pcm_16khz");
      expect(pcmStream.sampleRateHz).toBe(16000);
      expect(pcmStream.chunks.length).toBeGreaterThan(0);
      expect(pcmStream.chunks[0]?.byteLength).toBe(1280);
      expect(pcmStream.chunks[pcmStream.chunks.length - 1]?.isFinal).toBe(true);
      expect(pcmStream.ttfaMs).toBeLessThan(TTFA_SLA_MS);
      expect(pcmStream.slaMet).toBe(true);

      const opusStream = streamSynthesizedAudioChunks({
        text: "नमस्ते, यह एक बहुभाषी वॉयस स्ट्रीमिंग परीक्षण है।",
        locale: "hi",
        voiceId: "r02-hi-neural-02",
        codec: "opus_24khz",
        chunkDurationMs: 40,
      });

      expect(opusStream.codec).toBe("opus_24khz");
      expect(opusStream.sampleRateHz).toBe(24000);
      expect(opusStream.chunks.length).toBeGreaterThan(0);
      expect(opusStream.ttfaMs).toBeLessThan(TTFA_SLA_MS);
      expect(opusStream.slaMet).toBe(true);
    });

    it("meets < 220ms TTFA SLA benchmark across 25 consecutive multilingual streaming runs", () => {
      const locales: ReadonlyArray<SupportedLocale> = SUPPORTED_LOCALES;
      let maxTtfaMs = 0;

      for (let i = 0; i < 25; i += 1) {
        const locale = locales[i % locales.length] ?? "en";
        const codec = i % 2 === 0 ? "pcm_16khz" : "opus_24khz";
        const result = streamSynthesizedAudioChunks({
          text: `Streaming benchmark iteration ${i} for multilingual synthesis.`,
          locale,
          voiceId: `r02-${locale}-neural-01`,
          codec,
        });

        expect(result.slaMet).toBe(true);
        expect(result.ttfaMs).toBeLessThan(TTFA_SLA_MS);
        if (result.ttfaMs > maxTtfaMs) {
          maxTtfaMs = result.ttfaMs;
        }
      }

      expect(maxTtfaMs).toBeLessThan(TTFA_SLA_MS);
    });
  });

  describe("R10 voice command intent parser", () => {
    it("parses create_section, update_theme, publish_site, and undo commands", () => {
      const createCmd = parseVoiceCommandIntent(
        "Create a new pricing section at the top",
        "en"
      );
      expect(createCmd.matched).toBe(true);
      expect(createCmd.intent).toBe("create_section");
      expect(createCmd.parameters["sectionType"]).toBe("pricing");
      expect(createCmd.parameters["position"]).toBe("top");

      const themeCmd = parseVoiceCommandIntent(
        "Update theme to dark mode with #4f46e5",
        "en"
      );
      expect(themeCmd.matched).toBe(true);
      expect(themeCmd.intent).toBe("update_theme");
      expect(themeCmd.parameters["colorMode"]).toBe("dark");
      expect(themeCmd.parameters["primaryColor"]).toBe("#4f46e5");

      const publishCmd = parseVoiceCommandIntent(
        "Publish site to staging preview",
        "en"
      );
      expect(publishCmd.matched).toBe(true);
      expect(publishCmd.intent).toBe("publish_site");
      expect(publishCmd.parameters["environment"]).toBe("staging");

      const undoCmd = parseVoiceCommandIntent("Undo last 3 changes", "en");
      expect(undoCmd.matched).toBe(true);
      expect(undoCmd.intent).toBe("undo");
      expect(undoCmd.parameters["steps"]).toBe(3);
    });

    it("supports multilingual utterances and returns unknown for unrecognized commands", () => {
      const hiPublish = parseVoiceCommandIntent("साइट पब्लिश करो", "hi");
      expect(hiPublish.matched).toBe(true);
      expect(hiPublish.intent).toBe("publish_site");

      const jaUndo = parseVoiceCommandIntent("元に戻す", "ja");
      expect(jaUndo.matched).toBe(true);
      expect(jaUndo.intent).toBe("undo");

      const unknown = parseVoiceCommandIntent(
        "What is the weather in Tokyo?",
        "en"
      );
      expect(unknown.matched).toBe(false);
      expect(unknown.intent).toBe("unknown");
      expect(unknown.confidence).toBe(0);
    });
  });

  describe("[SES-1] ReBAC tenant isolation & IDOR 403 denial", () => {
    it("denies cross-tenant POST actions and cross-tenant GET session lookups with 403 TENANT_ACCESS_DENIED", () => {
      const adapter = createVoiceMultimodalAdapter();

      const deniedPost = adapter.handleActionRequest(
        buildValidTtsPayload({
          tenantId: "tenant_alpha",
          idempotencyKey: "idem_idor_1",
        }),
        {
          authenticatedTenantId: "tenant_beta",
          authenticatedActorId: "actor_beta",
        }
      );
      expect(deniedPost.status).toBe(403);
      expect(deniedPost.body.ok).toBe(false);
      if (!deniedPost.body.ok) {
        expect(deniedPost.body.code).toBe("TENANT_ACCESS_DENIED");
      }

      const created = adapter.handleActionRequest(
        buildValidTtsPayload({
          tenantId: "tenant_alpha",
          idempotencyKey: "idem_alpha_1",
        }),
        {
          authenticatedTenantId: "tenant_alpha",
          authenticatedActorId: "actor_01",
        }
      );
      expect(created.status).toBe(201);
      expect(created.body.ok).toBe(true);

      const sessionId = created.body.ok ? created.body.session.sessionId : "";

      const idorGet = adapter.handleLoaderRequest(
        { tenantId: "tenant_beta", sessionId },
        {
          authenticatedTenantId: "tenant_beta",
          authenticatedActorId: "actor_beta",
        }
      );
      expect(idorGet.status).toBe(403);
      expect(idorGet.body.ok).toBe(false);
      if (!idorGet.body.ok) {
        expect(idorGet.body.code).toBe("TENANT_ACCESS_DENIED");
      }

      const validGet = adapter.handleLoaderRequest(
        { tenantId: "tenant_alpha", sessionId },
        {
          authenticatedTenantId: "tenant_alpha",
          authenticatedActorId: "actor_01",
        }
      );
      expect(validGet.status).toBe(200);
      expect(validGet.body.ok).toBe(true);
    });
  });

  describe("Idempotency replay & 409 conflict detection", () => {
    it("replays identical payloads with 200 and rejects mismatched payloads with 409 IDEMPOTENCY_CONFLICT", () => {
      const adapter = createVoiceMultimodalAdapter();
      const auth = {
        authenticatedTenantId: "tenant_alpha",
        authenticatedActorId: "actor_01",
      };

      const first = adapter.handleActionRequest(
        buildValidTtsPayload({ idempotencyKey: "idem_replay_01" }),
        auth
      );
      expect(first.status).toBe(201);
      expect(first.body.ok).toBe(true);
      expect(adapter.getEmittedEvents().length).toBe(1);

      const replay = adapter.handleActionRequest(
        buildValidTtsPayload({ idempotencyKey: "idem_replay_01" }),
        auth
      );
      expect(replay.status).toBe(200);
      expect(replay.body.ok).toBe(true);
      if (first.body.ok && replay.body.ok) {
        expect(replay.body.idempotencyReplay).toBe(true);
        expect(replay.body.session.sessionId).toBe(
          first.body.session.sessionId
        );
      }
      expect(adapter.getEmittedEvents().length).toBe(1);

      const conflict = adapter.handleActionRequest(
        buildValidTtsPayload({
          idempotencyKey: "idem_replay_01",
          text: "Different payload text using the same key",
        }),
        auth
      );
      expect(conflict.status).toBe(409);
      expect(conflict.body.ok).toBe(false);
      if (!conflict.body.ok) {
        expect(conflict.body.code).toBe("IDEMPOTENCY_CONFLICT");
      }
    });
  });

  describe("[SES-2] Degraded fallback drill & [SES-3] CloudEvents emission", () => {
    it("returns deterministic SSML/text-only fallback receipt when R02 TTS or R10 ASR is unavailable and emits CloudEvents", () => {
      const observedEvents: Array<CloudEventEnvelope> = [];
      const adapter = createVoiceMultimodalAdapter({
        upstreamR02Available: false,
        upstreamR10Available: false,
        onEmitEvent: (event) => {
          observedEvents.push(event);
        },
      });

      const auth = {
        authenticatedTenantId: "tenant_alpha",
        authenticatedActorId: "actor_01",
      };

      const degradedTts = adapter.handleActionRequest(
        buildValidTtsPayload({
          mode: "tts",
          locale: "es",
          text: "Hola & bienvenido a Webstudio",
          idempotencyKey: "idem_degraded_tts",
        }),
        auth
      );

      expect(degradedTts.status).toBe(201);
      expect(degradedTts.body.ok).toBe(true);
      if (degradedTts.body.ok) {
        expect(degradedTts.body.degraded).toBe(true);
        expect(degradedTts.body.fallbackReason).toBe(
          "R02_TTS_UPSTREAM_UNAVAILABLE"
        );
        expect(degradedTts.body.session.status).toBe("degraded_fallback");
        expect(degradedTts.body.session.audioStream).toBeNull();
        expect(degradedTts.body.session.fallbackReceipt?.format).toBe(
          "ssml_text_only"
        );
        expect(degradedTts.body.session.fallbackReceipt?.ssml).toContain(
          'xml:lang="es"'
        );
        expect(degradedTts.body.session.fallbackReceipt?.ssml).toContain(
          "Hola &amp; bienvenido a Webstudio"
        );
      }

      const degradedAsr = adapter.handleActionRequest(
        buildValidTtsPayload({
          mode: "voice_command",
          locale: "en",
          text: "Publish site",
          idempotencyKey: "idem_degraded_asr",
        }),
        auth
      );

      expect(degradedAsr.status).toBe(201);
      expect(degradedAsr.body.ok).toBe(true);
      if (degradedAsr.body.ok) {
        expect(degradedAsr.body.degraded).toBe(true);
        expect(degradedAsr.body.fallbackReason).toBe(
          "R10_ASR_UPSTREAM_UNAVAILABLE"
        );
      }

      expect(observedEvents.length).toBe(2);
      const firstEvent = observedEvents[0];
      expect(firstEvent?.specversion).toBe("1.0");
      expect(firstEvent?.type).toBe(CLOUD_EVENT_TYPE);
      expect(firstEvent?.source).toBe(ROUTE_PATH);
      expect(firstEvent?.data.entity).toBe(ENTITY_NAME);
      expect(firstEvent?.data.contract).toBe(CONTRACT_ID);
      expect(firstEvent?.data.owner).toBe(CONTRACT_OWNER);
      expect(firstEvent?.data.degraded).toBe(true);
    });
  });

  describe("Remix loader/action route contract", () => {
    it("handles POST voice_command creation, GET tenant listing, and degraded header drill via thin Remix route", async () => {
      const postReq = new Request(`https://builder.local${ROUTE_PATH}`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-tenant-id": "tenant_route",
          "x-actor-id": "actor_route",
        },
        body: JSON.stringify(
          buildValidTtsPayload({
            tenantId: "tenant_route",
            actorId: "actor_route",
            mode: "voice_command",
            locale: "en",
            codec: "opus_24khz",
            text: "Add hero section at the top",
            idempotencyKey: "idem_route_vc_1",
          })
        ),
      });

      const postRes = await routeAction({ request: postReq });
      expect(postRes.status).toBe(201);
      expect(postRes.headers.get("x-contract-id")).toBe(CONTRACT_ID);
      expect(postRes.headers.get("x-contract-owner")).toBe(CONTRACT_OWNER);

      const postJson =
        (await postRes.json()) as AudioSessionActionSuccessPayload;
      expect(postJson.ok).toBe(true);
      expect(postJson.session.voiceCommand?.intent).toBe("create_section");
      expect(postJson.session.audioStream?.slaMet).toBe(true);

      const getReq = new Request(
        `https://builder.local${ROUTE_PATH}?tenantId=tenant_route`,
        {
          method: "GET",
          headers: {
            "x-tenant-id": "tenant_route",
          },
        }
      );
      const getRes = await routeLoader({ request: getReq });
      expect(getRes.status).toBe(200);
      const getJson = (await getRes.json()) as {
        readonly ok: boolean;
        readonly entity: string;
        readonly sessions: ReadonlyArray<{ readonly sessionId: string }>;
      };
      expect(getJson.ok).toBe(true);
      expect(getJson.entity).toBe(ENTITY_NAME);
      expect(getJson.sessions.length).toBe(1);

      const degradedReq = new Request(`https://builder.local${ROUTE_PATH}`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-tenant-id": "tenant_route",
          "x-upstream-tts-status": "unavailable",
        },
        body: JSON.stringify(
          buildValidTtsPayload({
            tenantId: "tenant_route",
            actorId: "actor_route",
            mode: "tts",
            idempotencyKey: "idem_route_degraded",
          })
        ),
      });
      const degradedRes = await routeAction({ request: degradedReq });
      expect(degradedRes.status).toBe(201);
      expect(degradedRes.headers.get("x-r05-degraded")).toBe("true");

      const badJsonReq = new Request(`https://builder.local${ROUTE_PATH}`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-tenant-id": "tenant_route",
        },
        body: "{bad-json",
      });
      const badJsonRes = await routeAction({ request: badJsonReq });
      expect(badJsonRes.status).toBe(400);
      const badJsonBody = (await badJsonRes.json()) as AudioSessionErrorPayload;
      expect(badJsonBody.code).toBe("INVALID_JSON");
    });
  });
});
