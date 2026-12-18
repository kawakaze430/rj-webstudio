import { W3C_PUBLIC_HTTP_BASE_PATH } from "./openapi-spec";
import type {
  W3cErrorEnvelope,
  W3cTelemetryEvent,
} from "./w3c_design_token_system_adapter";
import type {
  AstTagRule,
  CompileTokensOutput,
  CompileTokensRequest,
  PersistedStateRecord,
} from "./w3c_design_token_system_schema";

export interface W3cDesignTokenClientConfig {
  readonly baseUrl: string;
  readonly tenantId: string;
  readonly actorId: string;
  readonly scopes?: readonly string[];
  readonly bearerToken?: string;
  readonly fetchImpl?: typeof fetch;
}

export interface W3cCompileClientInput {
  readonly idempotencyKey: string;
  readonly tokens: Record<string, unknown>;
  readonly astRules?: readonly AstTagRule[];
  readonly options?: CompileTokensRequest["options"];
  readonly traceId?: string;
  readonly correlationId?: string;
}

export interface W3cHealthStatus {
  readonly status: string;
  readonly circuitState: string;
  readonly owner: string;
  readonly feature: string;
}

export interface ParsedSseEvent {
  readonly event: string;
  readonly id?: string;
  readonly data: string;
}

export interface W3cDesignTokenClient {
  readonly compile: (
    input: W3cCompileClientInput
  ) => Promise<CompileTokensOutput>;
  readonly compileStream: (
    input: W3cCompileClientInput,
    onEvent: (event: W3cTelemetryEvent) => void
  ) => Promise<CompileTokensOutput>;
  readonly getExecution: (executionId: string) => Promise<CompileTokensOutput>;
  readonly listExecutions: (limit?: number) => Promise<PersistedStateRecord[]>;
  readonly getHealth: () => Promise<W3cHealthStatus>;
}

export class W3cSdkError extends Error {
  readonly statusCode: number;
  readonly code: string;
  readonly retryable: boolean;
  readonly envelope?: W3cErrorEnvelope;

  constructor(
    message: string,
    statusCode: number,
    code: string,
    retryable: boolean,
    envelope?: W3cErrorEnvelope
  ) {
    super(message);
    this.name = "W3cSdkError";
    this.statusCode = statusCode;
    this.code = code;
    this.retryable = retryable;
    this.envelope = envelope;
  }
}

const isRecord = (value: unknown): value is Record<string, unknown> => {
  return typeof value === "object" && value !== null && !Array.isArray(value);
};

const normalizeEndpointUrl = (baseUrl: string): string => {
  const trimmed = baseUrl.replace(/\/+$/, "");
  if (trimmed.endsWith(W3C_PUBLIC_HTTP_BASE_PATH)) {
    return trimmed;
  }
  return `${trimmed}${W3C_PUBLIC_HTTP_BASE_PATH}`;
};

const parseSingleSseFrame = (frame: string): ParsedSseEvent | null => {
  const lines = frame.split("\n");
  let eventName = "message";
  let hasExplicitEvent = false;
  let eventId: string | undefined;
  const dataLines: string[] = [];

  for (const line of lines) {
    if (line.length === 0 || line.startsWith(":")) {
      continue;
    }
    const colonIndex = line.indexOf(":");
    const field = colonIndex === -1 ? line : line.slice(0, colonIndex);
    let value = colonIndex === -1 ? "" : line.slice(colonIndex + 1);
    if (value.startsWith(" ")) {
      value = value.slice(1);
    }

    if (field === "event") {
      eventName = value;
      hasExplicitEvent = true;
    } else if (field === "id") {
      eventId = value;
    } else if (field === "data") {
      dataLines.push(value);
    }
  }

  if (dataLines.length === 0 && !hasExplicitEvent) {
    return null;
  }

  const parsed: ParsedSseEvent =
    eventId !== undefined
      ? { event: eventName, id: eventId, data: dataLines.join("\n") }
      : { event: eventName, data: dataLines.join("\n") };

  return parsed;
};

export const parseSseChunk = (
  raw: string
): Array<{ event: string; id?: string; data: string }> => {
  const normalized = raw.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  const rawFrames = normalized.split("\n\n");
  const events: Array<{ event: string; id?: string; data: string }> = [];

  for (const frame of rawFrames) {
    const trimmedFrame = frame.trim();
    if (trimmedFrame.length === 0) {
      continue;
    }
    const parsed = parseSingleSseFrame(frame);
    if (parsed !== null) {
      events.push(parsed);
    }
  }

  return events;
};

const extractCompileOutput = (parsed: unknown): CompileTokensOutput | null => {
  if (!isRecord(parsed)) {
    return null;
  }
  if (isRecord(parsed.output)) {
    return parsed.output as unknown as CompileTokensOutput;
  }
  if (isRecord(parsed.result)) {
    return parsed.result as unknown as CompileTokensOutput;
  }
  if (
    typeof parsed.executionId === "string" ||
    Array.isArray(parsed.tokens) ||
    typeof parsed.auditChecksum === "string"
  ) {
    return parsed as unknown as CompileTokensOutput;
  }
  return null;
};

const readErrorFromResponse = async (
  response: Response
): Promise<W3cSdkError> => {
  const rawText = await response.text();
  if (rawText.length > 0) {
    try {
      const parsed: unknown = JSON.parse(rawText);
      if (isRecord(parsed)) {
        const envelope = (isRecord(parsed.error)
          ? parsed.error
          : parsed) as unknown as W3cErrorEnvelope;
        const envelopeRecord = envelope as unknown as Record<string, unknown>;
        const code =
          typeof envelopeRecord.code === "string"
            ? envelopeRecord.code
            : `HTTP_${response.status}`;
        const message =
          typeof envelopeRecord.message === "string"
            ? envelopeRecord.message
            : `W3C API request failed with status ${response.status}`;
        const retryable =
          typeof envelopeRecord.retryable === "boolean"
            ? envelopeRecord.retryable
            : response.status >= 500 || response.status === 429;
        return new W3cSdkError(
          message,
          response.status,
          code,
          retryable,
          envelope
        );
      }
    } catch {
      // Fall through to plain-text error below.
    }
  }
  return new W3cSdkError(
    rawText || `W3C API request failed with status ${response.status}`,
    response.status,
    `HTTP_${response.status}`,
    response.status >= 500 || response.status === 429
  );
};

export const createW3cDesignTokenClient = (
  config: W3cDesignTokenClientConfig
): W3cDesignTokenClient => {
  const endpoint = normalizeEndpointUrl(config.baseUrl);
  const fetcher = config.fetchImpl ?? globalThis.fetch;

  const buildHeaders = (options: {
    readonly accept: string;
    readonly contentType?: string;
    readonly idempotencyKey?: string;
    readonly traceId?: string;
    readonly correlationId?: string;
  }): Record<string, string> => {
    const headers: Record<string, string> = {
      Accept: options.accept,
      "x-tenant-id": config.tenantId,
      "x-actor-id": config.actorId,
    };
    if (options.contentType !== undefined) {
      headers["Content-Type"] = options.contentType;
    }
    if (config.scopes && config.scopes.length > 0) {
      headers["x-scopes"] = config.scopes.join(",");
    }
    if (config.bearerToken !== undefined && config.bearerToken.length > 0) {
      headers.Authorization = `Bearer ${config.bearerToken}`;
    }
    if (options.idempotencyKey !== undefined) {
      headers["Idempotency-Key"] = options.idempotencyKey;
    }
    if (options.traceId !== undefined) {
      headers["x-trace-id"] = options.traceId;
    }
    if (options.correlationId !== undefined) {
      headers["x-correlation-id"] = options.correlationId;
    }
    return headers;
  };

  const buildCompilePayload = (
    input: W3cCompileClientInput
  ): Record<string, unknown> => {
    const payload: Record<string, unknown> = {
      schemaVersion: "1.0.0",
      tenantId: config.tenantId,
      idempotencyKey: input.idempotencyKey,
      tokens: input.tokens,
    };
    if (input.astRules !== undefined) {
      payload.astRules = input.astRules;
    }
    if (input.options !== undefined) {
      payload.options = input.options;
    }
    if (input.traceId !== undefined) {
      payload.traceId = input.traceId;
    }
    if (input.correlationId !== undefined) {
      payload.correlationId = input.correlationId;
    }
    return payload;
  };

  const compile = async (
    input: W3cCompileClientInput
  ): Promise<CompileTokensOutput> => {
    const response = await fetcher(endpoint, {
      method: "POST",
      headers: buildHeaders({
        accept: "application/json",
        contentType: "application/json",
        idempotencyKey: input.idempotencyKey,
        traceId: input.traceId,
        correlationId: input.correlationId,
      }),
      body: JSON.stringify(buildCompilePayload(input)),
    });

    if (!response.ok) {
      throw await readErrorFromResponse(response);
    }

    const parsed: unknown = await response.json();
    const output = extractCompileOutput(parsed);
    if (output === null) {
      throw new W3cSdkError(
        "Unexpected compile response payload",
        response.status,
        "W3C_SDK_INVALID_RESPONSE",
        false
      );
    }
    return output;
  };

  const compileStream = async (
    input: W3cCompileClientInput,
    onEvent: (event: W3cTelemetryEvent) => void
  ): Promise<CompileTokensOutput> => {
    const response = await fetcher(endpoint, {
      method: "POST",
      headers: buildHeaders({
        accept: "text/event-stream",
        contentType: "application/json",
        idempotencyKey: input.idempotencyKey,
        traceId: input.traceId,
        correlationId: input.correlationId,
      }),
      body: JSON.stringify(buildCompilePayload(input)),
    });

    if (!response.ok) {
      throw await readErrorFromResponse(response);
    }

    let finalOutput: CompileTokensOutput | null = null;

    const processFrameList = (
      frames: ReadonlyArray<{ event: string; id?: string; data: string }>
    ): void => {
      for (const frame of frames) {
        if (frame.data.length === 0) {
          continue;
        }
        let parsed: unknown;
        try {
          parsed = JSON.parse(frame.data);
        } catch {
          continue;
        }

        if (
          frame.event === "error" ||
          (isRecord(parsed) && isRecord(parsed.error))
        ) {
          const errRecord =
            isRecord(parsed) && isRecord(parsed.error)
              ? parsed.error
              : isRecord(parsed)
                ? parsed
                : {};
          const code =
            typeof errRecord.code === "string"
              ? errRecord.code
              : "W3C_STREAM_ERROR";
          const message =
            typeof errRecord.message === "string"
              ? errRecord.message
              : "W3C SSE compilation stream returned an error";
          const retryable =
            typeof errRecord.retryable === "boolean"
              ? errRecord.retryable
              : false;
          throw new W3cSdkError(
            message,
            response.status,
            code,
            retryable,
            parsed as unknown as W3cErrorEnvelope
          );
        }

        if (
          frame.event === "result" ||
          frame.event === "complete" ||
          frame.event === "completed" ||
          frame.event === "final"
        ) {
          const maybeOutput = extractCompileOutput(parsed);
          if (maybeOutput !== null) {
            finalOutput = maybeOutput;
          }
          if (isRecord(parsed) && typeof parsed.eventType === "string") {
            onEvent(parsed as unknown as W3cTelemetryEvent);
          }
          continue;
        }

        if (isRecord(parsed)) {
          onEvent(parsed as unknown as W3cTelemetryEvent);
          const embeddedOutput =
            isRecord(parsed.output) || isRecord(parsed.result)
              ? extractCompileOutput(parsed)
              : null;
          if (embeddedOutput !== null) {
            finalOutput = embeddedOutput;
          }
        }
      }
    };

    if (response.body === null) {
      const fullText = await response.text();
      processFrameList(parseSseChunk(fullText));
    } else {
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";

      while (true) {
        const chunk = await reader.read();
        if (chunk.done) {
          buffer += decoder.decode();
          break;
        }
        buffer += decoder.decode(chunk.value, { stream: true });
        const normalized = buffer.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
        const lastSeparatorIndex = normalized.lastIndexOf("\n\n");
        if (lastSeparatorIndex !== -1) {
          const completePart = normalized.slice(0, lastSeparatorIndex + 2);
          buffer = normalized.slice(lastSeparatorIndex + 2);
          processFrameList(parseSseChunk(completePart));
        } else {
          buffer = normalized;
        }
      }

      if (buffer.trim().length > 0) {
        processFrameList(parseSseChunk(buffer));
      }
    }

    if (finalOutput === null) {
      throw new W3cSdkError(
        "SSE stream ended without a terminal compilation result",
        response.status,
        "W3C_STREAM_INCOMPLETE",
        true
      );
    }

    return finalOutput;
  };

  const getExecution = async (
    executionId: string
  ): Promise<CompileTokensOutput> => {
    const response = await fetcher(
      `${endpoint}/${encodeURIComponent(executionId)}`,
      {
        method: "GET",
        headers: buildHeaders({
          accept: "application/json",
        }),
      }
    );

    if (!response.ok) {
      throw await readErrorFromResponse(response);
    }

    const parsed: unknown = await response.json();
    const output = extractCompileOutput(parsed);
    if (output === null) {
      throw new W3cSdkError(
        "Unexpected execution response payload",
        response.status,
        "W3C_SDK_INVALID_RESPONSE",
        false
      );
    }
    return output;
  };

  const listExecutions = async (
    limit?: number
  ): Promise<PersistedStateRecord[]> => {
    const query =
      limit !== undefined ? `?limit=${encodeURIComponent(String(limit))}` : "";
    const response = await fetcher(`${endpoint}${query}`, {
      method: "GET",
      headers: buildHeaders({
        accept: "application/json",
      }),
    });

    if (!response.ok) {
      throw await readErrorFromResponse(response);
    }

    const parsed: unknown = await response.json();
    if (Array.isArray(parsed)) {
      return parsed as PersistedStateRecord[];
    }
    if (isRecord(parsed) && Array.isArray(parsed.items)) {
      return parsed.items as PersistedStateRecord[];
    }
    if (isRecord(parsed) && Array.isArray(parsed.executions)) {
      return parsed.executions as PersistedStateRecord[];
    }
    throw new W3cSdkError(
      "Unexpected executions list payload",
      response.status,
      "W3C_SDK_INVALID_RESPONSE",
      false
    );
  };

  const getHealth = async (): Promise<W3cHealthStatus> => {
    const response = await fetcher(`${endpoint}/health`, {
      method: "GET",
      headers: buildHeaders({
        accept: "application/json",
      }),
    });

    if (!response.ok) {
      throw await readErrorFromResponse(response);
    }

    const parsed: unknown = await response.json();
    if (!isRecord(parsed)) {
      throw new W3cSdkError(
        "Unexpected health response payload",
        response.status,
        "W3C_SDK_INVALID_RESPONSE",
        false
      );
    }

    return {
      status: typeof parsed.status === "string" ? parsed.status : "unknown",
      circuitState:
        typeof parsed.circuitState === "string"
          ? parsed.circuitState
          : isRecord(parsed.circuitBreaker) &&
              typeof parsed.circuitBreaker.state === "string"
            ? parsed.circuitBreaker.state
            : "UNKNOWN",
      owner: typeof parsed.owner === "string" ? parsed.owner : "OWN-13",
      feature: typeof parsed.feature === "string" ? parsed.feature : "R05-F01",
    };
  };

  return {
    compile,
    compileStream,
    getExecution,
    listExecutions,
    getHealth,
  };
};
