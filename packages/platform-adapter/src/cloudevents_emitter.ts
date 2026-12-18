import { randomBytes, randomUUID } from "node:crypto";
import { performance } from "node:perf_hooks";

export const CLOUDEVENTS_SPEC_VERSION = "1.0" as const;
export const P5_INTEGRATION_EVENT_TYPE =
  "com.atelier.r05.final_platform_integration_p5_atelier_creative_s.v1" as const;
export const P5_EVENT_SOURCE = "/atelier/p5/r05-webstudio" as const;
export const P5_SDK_CONTRACT = "contracts.platform.sdk.p1_p8.v1" as const;
export const P5_SDK_PACKAGE = "@atelier/r05-webstudio-sdk" as const;
export const MAX_SDK_HOP_OVERHEAD_MS = 25;

const TRACEPARENT_REGEX = /^00-([0-9a-f]{32})-([0-9a-f]{16})-([0-9a-f]{2})$/;
const ZERO_TRACE_ID = "00000000000000000000000000000000";
const ZERO_SPAN_ID = "0000000000000000";

export interface ParsedTraceparent {
  readonly version: "00";
  readonly traceId: string;
  readonly spanId: string;
  readonly traceFlags: string;
}

export interface CloudEventEnvelope<
  TData extends Record<string, unknown> = Record<string, unknown>,
> {
  readonly specversion: typeof CLOUDEVENTS_SPEC_VERSION;
  readonly id: string;
  readonly source: string;
  readonly type: string;
  readonly subject: string;
  readonly time: string;
  readonly datacontenttype: "application/json";
  readonly traceparent: string;
  readonly tracestate?: string;
  readonly tenantid: string;
  readonly platformid: string;
  readonly contract: string;
  readonly sdk: string;
  readonly data: TData;
}

export interface EmitCloudEventInput<
  TData extends Record<string, unknown> = Record<string, unknown>,
> {
  readonly tenantId: string;
  readonly platformId?: string;
  readonly subject: string;
  readonly traceparent?: string;
  readonly tracestate?: string;
  readonly source?: string;
  readonly type?: string;
  readonly data: TData;
}

export interface CloudEventEmissionResult<
  TData extends Record<string, unknown> = Record<string, unknown>,
> {
  readonly event: CloudEventEnvelope<TData>;
  readonly traceparent: string;
  readonly hopOverheadMs: number;
  readonly withinSla: boolean;
  readonly slaBudgetMs: number;
}

export type CloudEventSink = (
  event: CloudEventEnvelope<Record<string, unknown>>
) => void;

export const parseTraceparent = (
  value: string | undefined
): ParsedTraceparent | null => {
  if (typeof value !== "string") {
    return null;
  }
  const normalized = value.trim().toLowerCase();
  const match = TRACEPARENT_REGEX.exec(normalized);
  if (match === null) {
    return null;
  }
  const traceId = match[1];
  const spanId = match[2];
  const traceFlags = match[3];
  if (
    traceId === undefined ||
    spanId === undefined ||
    traceFlags === undefined
  ) {
    return null;
  }
  if (traceId === ZERO_TRACE_ID || spanId === ZERO_SPAN_ID) {
    return null;
  }
  return {
    version: "00",
    traceId,
    spanId,
    traceFlags,
  };
};

export const isValidTraceparent = (
  value: string | undefined
): value is string => {
  return parseTraceparent(value) !== null;
};

const generateNonZeroHex = (byteLength: number): string => {
  let candidate = randomBytes(byteLength).toString("hex");
  while (/^0+$/.test(candidate)) {
    candidate = randomBytes(byteLength).toString("hex");
  }
  return candidate;
};

export const generateTraceparent = (sampled = true): string => {
  const traceId = generateNonZeroHex(16);
  const spanId = generateNonZeroHex(8);
  const flags = sampled ? "01" : "00";
  return `00-${traceId}-${spanId}-${flags}`;
};

export const deriveChildTraceparent = (incoming?: string): string => {
  const parsed = parseTraceparent(incoming);
  if (parsed === null) {
    return generateTraceparent(true);
  }
  const nextSpanId = generateNonZeroHex(8);
  return `${parsed.version}-${parsed.traceId}-${nextSpanId}-${parsed.traceFlags}`;
};

export class CloudEventsEmitter {
  private readonly emittedEvents: CloudEventEnvelope<Record<string, unknown>>[];
  private readonly sinks: CloudEventSink[];
  private readonly slaBudgetMs: number;

  constructor(slaBudgetMs = MAX_SDK_HOP_OVERHEAD_MS) {
    this.emittedEvents = [];
    this.sinks = [];
    this.slaBudgetMs = slaBudgetMs;
  }

  public registerSink(sink: CloudEventSink): () => void {
    this.sinks.push(sink);
    return () => {
      const idx = this.sinks.indexOf(sink);
      if (idx !== -1) {
        this.sinks.splice(idx, 1);
      }
    };
  }

  public emit<TData extends Record<string, unknown>>(
    input: EmitCloudEventInput<TData>
  ): CloudEventEmissionResult<TData> {
    const startedAt = performance.now();
    const propagatedTraceparent = deriveChildTraceparent(input.traceparent);

    const envelope: CloudEventEnvelope<TData> = {
      specversion: CLOUDEVENTS_SPEC_VERSION,
      id: randomUUID(),
      source: input.source ?? P5_EVENT_SOURCE,
      type: input.type ?? P5_INTEGRATION_EVENT_TYPE,
      subject: input.subject,
      time: new Date().toISOString(),
      datacontenttype: "application/json",
      traceparent: propagatedTraceparent,
      ...(input.tracestate !== undefined
        ? { tracestate: input.tracestate }
        : {}),
      tenantid: input.tenantId,
      platformid: input.platformId ?? "P5",
      contract: P5_SDK_CONTRACT,
      sdk: P5_SDK_PACKAGE,
      data: input.data,
    };

    this.emittedEvents.push(envelope);
    for (const sink of this.sinks) {
      sink(envelope);
    }

    const hopOverheadMs = Number((performance.now() - startedAt).toFixed(4));
    return {
      event: envelope,
      traceparent: propagatedTraceparent,
      hopOverheadMs,
      withinSla: hopOverheadMs < this.slaBudgetMs,
      slaBudgetMs: this.slaBudgetMs,
    };
  }

  public getEmittedEvents(): readonly CloudEventEnvelope<
    Record<string, unknown>
  >[] {
    return [...this.emittedEvents];
  }

  public clear(): void {
    this.emittedEvents.length = 0;
  }
}

export const createCloudEventsEmitter = (
  slaBudgetMs = MAX_SDK_HOP_OVERHEAD_MS
): CloudEventsEmitter => {
  return new CloudEventsEmitter(slaBudgetMs);
};
