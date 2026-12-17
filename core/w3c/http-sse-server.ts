/**
 * Public REST + SSE HTTP Transport for R05-F01 (W3C Design Token System / OWN-13).
 *
 * AGENTS.md Public REST/SSE Exception:
 * - Consumer: External design-system clients, CI pipelines, and SSE telemetry
 *   subscribers consuming the public `/api/v2/rj_webstudio/w3c-design-token-system`
 *   contract (FR02).
 * - HTTP Requirement: Public versioned REST endpoint with standard HTTP
 *   `Idempotency-Key` semantics and `text/event-stream` Server-Sent Events
 *   streaming of `com.atelier.r05.w3c_design_token_system.v1` events.
 * - Internal Builder, CLI, dashboard, and canvas JSON calls MUST use the typed
 *   `w3cTokens.*` tRPC router (`core/w3c/trpc-bridge.ts`).
 */

import { randomUUID } from "node:crypto";
import { createServer } from "node:http";
import type { IncomingMessage, Server, ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { W3C_EVENT_TYPE } from "./w3c_design_token_system_schema.js";
import {
  W3cAdapterError,
  W3cDesignTokenSystemAdapter,
  authorizeTenantAction,
  createErrorEnvelope,
  toW3cErrorEnvelope,
} from "./w3c_design_token_system_adapter.js";
import type {
  AuthContext,
  W3cTelemetryEvent,
} from "./w3c_design_token_system_adapter.js";
import { createDefaultW3cAdapter } from "./trpc-bridge.js";

export const W3C_API_BASE_PATH =
  "/api/v2/rj_webstudio/w3c-design-token-system" as const;
export const W3C_HEALTH_PATH =
  "/api/v2/rj_webstudio/w3c-design-token-system/health" as const;
export const MAX_REQUEST_BODY_BYTES = 1024 * 1024; // 1 MiB

const DEFAULT_BEARER_SCOPES: readonly string[] = [
  "w3c:tokens:read",
  "w3c:tokens:write",
];

const parseScopesHeader = (raw: string): string[] => {
  return raw
    .split(/[\s,]+/)
    .map((scope) => scope.trim())
    .filter((scope) => scope.length > 0);
};

const parseBearerAuth = (
  authorizationHeader: string | null
): {
  tokenPresent: boolean;
  tenantId?: string;
  actorId?: string;
  scopes?: string[];
} => {
  if (!authorizationHeader) {
    return { tokenPresent: false };
  }
  const trimmed = authorizationHeader.trim();
  if (!trimmed.toLowerCase().startsWith("bearer ")) {
    return { tokenPresent: false };
  }
  const token = trimmed.slice(7).trim();
  if (token.length === 0) {
    return { tokenPresent: false };
  }

  let tenantId: string | undefined;
  let actorId: string | undefined;
  let scopes: string[] | undefined;

  if (token.includes("=")) {
    const parts = token.split(";");
    for (const part of parts) {
      const separatorIndex = part.indexOf("=");
      if (separatorIndex === -1) {
        continue;
      }
      const key = part.slice(0, separatorIndex).trim().toLowerCase();
      const value = part.slice(separatorIndex + 1).trim();
      if (key === "tenant" || key === "tenantid") {
        tenantId = value;
      } else if (key === "actor" || key === "actorid") {
        actorId = value;
      } else if (key === "scopes" || key === "scope") {
        scopes = parseScopesHeader(value);
      }
    }
  }

  return {
    tokenPresent: true,
    tenantId,
    actorId,
    scopes,
  };
};

const extractAuthContext = (
  headers: Headers,
  traceId: string,
  correlationId: string
): AuthContext => {
  const bearer = parseBearerAuth(headers.get("authorization"));
  const tenantId = headers.get("x-tenant-id")?.trim() || bearer.tenantId || "";
  const actorId = headers.get("x-actor-id")?.trim() || bearer.actorId || "";
  const rawScopesHeader = headers.get("x-scopes");

  let scopes: readonly string[] = [];
  if (rawScopesHeader !== null) {
    scopes = parseScopesHeader(rawScopesHeader);
  } else if (bearer.scopes !== undefined) {
    scopes = bearer.scopes;
  } else if (bearer.tokenPresent) {
    scopes = DEFAULT_BEARER_SCOPES;
  }

  return {
    tenantId,
    actorId,
    scopes,
    traceId,
    correlationId,
  };
};

const wantsSseStream = (request: Request, url: URL): boolean => {
  const accept = request.headers.get("accept") ?? "";
  const streamParam = url.searchParams.get("stream");
  return (
    accept.toLowerCase().includes("text/event-stream") ||
    streamParam === "true" ||
    streamParam === "1"
  );
};

const jsonResponse = (
  body: unknown,
  status: number,
  extraHeaders?: Record<string, string>
): Response => {
  const headers = new Headers({
    "content-type": "application/json; charset=utf-8",
    ...extraHeaders,
  });
  return new Response(JSON.stringify(body), { status, headers });
};

const formatSseFrame = (params: {
  event: string;
  id: string;
  data: unknown;
}): string => {
  return `event: ${params.event}\nid: ${params.id}\ndata: ${JSON.stringify(params.data)}\n\n`;
};

const readBoundedJsonBody = async (
  request: Request,
  traceId: string,
  correlationId: string
): Promise<Record<string, unknown>> => {
  const contentLengthHeader = request.headers.get("content-length");
  if (contentLengthHeader !== null) {
    const declaredLength = Number.parseInt(contentLengthHeader, 10);
    if (
      !Number.isNaN(declaredLength) &&
      declaredLength > MAX_REQUEST_BODY_BYTES
    ) {
      throw new W3cAdapterError({
        statusCode: 413,
        code: "OWN13_PAYLOAD_TOO_LARGE",
        message: `Request body exceeds maximum size of ${MAX_REQUEST_BODY_BYTES} bytes`,
        retryable: false,
        traceId,
        correlationId,
      });
    }
  }

  const rawBuffer = await request.arrayBuffer();
  if (rawBuffer.byteLength > MAX_REQUEST_BODY_BYTES) {
    throw new W3cAdapterError({
      statusCode: 413,
      code: "OWN13_PAYLOAD_TOO_LARGE",
      message: `Request body exceeds maximum size of ${MAX_REQUEST_BODY_BYTES} bytes`,
      retryable: false,
      traceId,
      correlationId,
    });
  }

  const text = new TextDecoder().decode(rawBuffer).trim();
  if (text.length === 0) {
    throw new W3cAdapterError({
      statusCode: 400,
      code: "OWN13_INVALID_JSON",
      message: "Request body must be a non-empty JSON object",
      retryable: false,
      traceId,
      correlationId,
    });
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new W3cAdapterError({
      statusCode: 400,
      code: "OWN13_INVALID_JSON",
      message: "Request body contains malformed JSON",
      retryable: false,
      traceId,
      correlationId,
    });
  }

  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new W3cAdapterError({
      statusCode: 400,
      code: "OWN13_INVALID_JSON",
      message: "Request body must be a JSON object",
      retryable: false,
      traceId,
      correlationId,
    });
  }

  return parsed as Record<string, unknown>;
};

const handlePostCompile = async (
  request: Request,
  url: URL,
  adapter: W3cDesignTokenSystemAdapter,
  auth: AuthContext,
  traceId: string,
  correlationId: string
): Promise<Response> => {
  const payload = await readBoundedJsonBody(request, traceId, correlationId);
  const idempotencyHeader = request.headers.get("idempotency-key")?.trim();

  const mergedPayload: Record<string, unknown> = {
    ...payload,
  };
  if (typeof mergedPayload.tenantId !== "string" && auth.tenantId.length > 0) {
    mergedPayload.tenantId = auth.tenantId;
  }
  if (
    typeof mergedPayload.idempotencyKey !== "string" &&
    idempotencyHeader &&
    idempotencyHeader.length > 0
  ) {
    mergedPayload.idempotencyKey = idempotencyHeader;
  }

  const targetTenantId =
    typeof mergedPayload.tenantId === "string"
      ? mergedPayload.tenantId
      : auth.tenantId;
  authorizeTenantAction(auth, targetTenantId, "w3c:tokens:write");

  const allowChaosSimulation = process.env.NODE_ENV !== "production";
  const simulatePoolFailure =
    allowChaosSimulation &&
    (request.headers.get("x-simulate-pool-failure") === "true" ||
      url.searchParams.get("simulatePoolFailure") === "true");

  if (wantsSseStream(request, url)) {
    const encoder = new TextEncoder();
    const stream = new ReadableStream<Uint8Array>({
      start: (controller) => {
        const sendEvent = (event: W3cTelemetryEvent): void => {
          controller.enqueue(
            encoder.encode(
              formatSseFrame({
                event: W3C_EVENT_TYPE,
                id: event.id,
                data: event,
              })
            )
          );
        };

        void (async () => {
          try {
            const result = await adapter.executeCompile(auth, mergedPayload, {
              onEvent: sendEvent,
              simulatePoolFailure,
            });
            controller.enqueue(
              encoder.encode(
                formatSseFrame({
                  event: W3C_EVENT_TYPE,
                  id: randomUUID(),
                  data: {
                    type: W3C_EVENT_TYPE,
                    specversion: "1.0",
                    source: "rj-webstudio/core/w3c",
                    tenantId: targetTenantId,
                    traceId,
                    correlationId,
                    result,
                  },
                })
              )
            );
            controller.close();
          } catch (error) {
            const { envelope } = toW3cErrorEnvelope(
              error,
              traceId,
              correlationId
            );
            controller.enqueue(
              encoder.encode(
                formatSseFrame({
                  event: W3C_EVENT_TYPE,
                  id: randomUUID(),
                  data: envelope,
                })
              )
            );
            controller.close();
          }
        })();
      },
    });

    return new Response(stream, {
      status: 200,
      headers: {
        "content-type": "text/event-stream; charset=utf-8",
        "cache-control": "no-cache, no-transform",
        connection: "keep-alive",
        "x-trace-id": traceId,
        "x-correlation-id": correlationId,
      },
    });
  }

  const output = await adapter.executeCompile(auth, mergedPayload, {
    simulatePoolFailure,
  });
  const statusCode = output.deduplicated ? 200 : 201;

  return jsonResponse(output, statusCode, {
    "x-audit-checksum": output.auditChecksum,
    "x-trace-id": traceId,
    "x-correlation-id": correlationId,
    "x-idempotency-deduplicated": output.deduplicated ? "true" : "false",
  });
};

const handleGetRequest = async (
  request: Request,
  url: URL,
  adapter: W3cDesignTokenSystemAdapter,
  auth: AuthContext,
  traceId: string,
  correlationId: string,
  pathExecutionId?: string
): Promise<Response> => {
  const requestedTenantId =
    url.searchParams.get("tenantId")?.trim() || auth.tenantId;
  const executionId = pathExecutionId ?? url.searchParams.get("id")?.trim();

  if (executionId && executionId.length > 0) {
    const execution = await adapter.getExecution(
      auth,
      requestedTenantId,
      executionId
    );
    if (!execution) {
      return jsonResponse(
        createErrorEnvelope({
          code: "OWN13_NOT_FOUND",
          message: `Execution '${executionId}' not found for tenant`,
          retryable: false,
          traceId,
          correlationId,
        }),
        404,
        {
          "x-trace-id": traceId,
          "x-correlation-id": correlationId,
        }
      );
    }
    return jsonResponse(execution, 200, {
      "x-audit-checksum": execution.auditChecksum,
      "x-trace-id": traceId,
      "x-correlation-id": correlationId,
    });
  }

  const accept = request.headers.get("accept") ?? "";
  const streamParam = url.searchParams.get("stream");
  if (
    (streamParam === "true" || streamParam === "1") &&
    accept.toLowerCase().includes("text/event-stream")
  ) {
    authorizeTenantAction(auth, requestedTenantId, "w3c:tokens:read");
    const encoder = new TextEncoder();
    let unsubscribe: (() => void) | null = null;

    const stream = new ReadableStream<Uint8Array>({
      start: (controller) => {
        controller.enqueue(encoder.encode(": connected\n\n"));
        unsubscribe = adapter.subscribeEvents(
          auth,
          requestedTenantId,
          (event) => {
            controller.enqueue(
              encoder.encode(
                formatSseFrame({
                  event: W3C_EVENT_TYPE,
                  id: event.id,
                  data: event,
                })
              )
            );
          }
        );

        const onAbort = (): void => {
          if (unsubscribe) {
            unsubscribe();
            unsubscribe = null;
          }
          try {
            controller.close();
          } catch {
            // Stream already closed.
          }
        };

        if (request.signal.aborted) {
          onAbort();
        } else {
          request.signal.addEventListener("abort", onAbort, { once: true });
        }
      },
      cancel: () => {
        if (unsubscribe) {
          unsubscribe();
          unsubscribe = null;
        }
      },
    });

    return new Response(stream, {
      status: 200,
      headers: {
        "content-type": "text/event-stream; charset=utf-8",
        "cache-control": "no-cache, no-transform",
        connection: "keep-alive",
        "x-trace-id": traceId,
        "x-correlation-id": correlationId,
      },
    });
  }

  const rawLimit = url.searchParams.get("limit");
  const parsedLimit =
    rawLimit !== null ? Number.parseInt(rawLimit, 10) : undefined;
  const limit =
    parsedLimit !== undefined && !Number.isNaN(parsedLimit)
      ? parsedLimit
      : undefined;

  const items = await adapter.listExecutions(auth, requestedTenantId, limit);
  return jsonResponse(
    {
      tenantId: requestedTenantId,
      count: items.length,
      items,
    },
    200,
    {
      "x-trace-id": traceId,
      "x-correlation-id": correlationId,
    }
  );
};

/**
 * Web Standard `Request -> Response` handler for `/api/v2/rj_webstudio/w3c-design-token-system`.
 */
export const handleW3cHttpRequest = async (
  request: Request,
  adapter: W3cDesignTokenSystemAdapter
): Promise<Response> => {
  const traceId = request.headers.get("x-trace-id")?.trim() || randomUUID();
  const correlationId =
    request.headers.get("x-correlation-id")?.trim() || randomUUID();
  const url = new URL(request.url);
  const pathname = url.pathname.replace(/\/+$/, "") || "/";

  try {
    if (pathname === W3C_HEALTH_PATH) {
      if (request.method !== "GET") {
        return jsonResponse(
          createErrorEnvelope({
            code: "OWN13_METHOD_NOT_ALLOWED",
            message: `Method ${request.method} not allowed on health endpoint`,
            retryable: false,
            traceId,
            correlationId,
          }),
          405,
          {
            "x-trace-id": traceId,
            "x-correlation-id": correlationId,
          }
        );
      }
      return jsonResponse(adapter.getHealth(), 200, {
        "x-trace-id": traceId,
        "x-correlation-id": correlationId,
      });
    }

    let pathExecutionId: string | undefined;
    if (pathname !== W3C_API_BASE_PATH) {
      const prefix = `${W3C_API_BASE_PATH}/`;
      if (pathname.startsWith(prefix)) {
        const segment = pathname.slice(prefix.length);
        if (segment.length > 0 && !segment.includes("/")) {
          try {
            pathExecutionId = decodeURIComponent(segment);
          } catch {
            pathExecutionId = undefined;
          }
        }
      }
      if (pathExecutionId === undefined) {
        return jsonResponse(
          createErrorEnvelope({
            code: "OWN13_NOT_FOUND",
            message: `Route '${pathname}' not found`,
            retryable: false,
            traceId,
            correlationId,
          }),
          404,
          {
            "x-trace-id": traceId,
            "x-correlation-id": correlationId,
          }
        );
      }
    }

    const auth = extractAuthContext(request.headers, traceId, correlationId);

    if (request.method === "POST" && pathExecutionId === undefined) {
      return await handlePostCompile(
        request,
        url,
        adapter,
        auth,
        traceId,
        correlationId
      );
    }

    if (request.method === "GET") {
      return await handleGetRequest(
        request,
        url,
        adapter,
        auth,
        traceId,
        correlationId,
        pathExecutionId
      );
    }

    return jsonResponse(
      createErrorEnvelope({
        code: "OWN13_METHOD_NOT_ALLOWED",
        message: `Method ${request.method} not allowed`,
        retryable: false,
        traceId,
        correlationId,
      }),
      405,
      {
        "x-trace-id": traceId,
        "x-correlation-id": correlationId,
      }
    );
  } catch (error) {
    const { statusCode, envelope } = toW3cErrorEnvelope(
      error,
      traceId,
      correlationId
    );
    return jsonResponse(envelope, statusCode, {
      "x-trace-id": traceId,
      "x-correlation-id": correlationId,
    });
  }
};

const readNodeRequestBody = async (
  req: IncomingMessage
): Promise<Uint8Array> => {
  const chunks: Buffer[] = [];
  let totalBytes = 0;

  for await (const chunk of req) {
    const bufferChunk = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    totalBytes += bufferChunk.byteLength;
    if (totalBytes > MAX_REQUEST_BODY_BYTES) {
      throw new W3cAdapterError({
        statusCode: 413,
        code: "OWN13_PAYLOAD_TOO_LARGE",
        message: `Request body exceeds maximum size of ${MAX_REQUEST_BODY_BYTES} bytes`,
        retryable: false,
      });
    }
    chunks.push(bufferChunk);
  }

  return Buffer.concat(chunks);
};

const nodeIncomingToWebRequest = async (
  req: IncomingMessage,
  signal: AbortSignal
): Promise<Request> => {
  const host = req.headers.host ?? "127.0.0.1";
  const rawUrl = req.url ?? "/";
  const fullUrl = `http://${host}${rawUrl}`;
  const method = req.method ?? "GET";

  const headers = new Headers();
  for (const [key, value] of Object.entries(req.headers)) {
    if (Array.isArray(value)) {
      for (const item of value) {
        headers.append(key, item);
      }
    } else if (typeof value === "string") {
      headers.set(key, value);
    }
  }

  const init: RequestInit = {
    method,
    headers,
    signal,
  };

  if (method !== "GET" && method !== "HEAD") {
    const bodyBytes = await readNodeRequestBody(req);
    init.body = Buffer.from(bodyBytes);
  }

  return new Request(fullUrl, init);
};

const writeWebResponseToNode = async (
  response: Response,
  res: ServerResponse
): Promise<void> => {
  const headerEntries: Record<string, string> = {};
  response.headers.forEach((value, key) => {
    headerEntries[key] = value;
  });
  res.writeHead(response.status, headerEntries);

  if (!response.body) {
    res.end();
    return;
  }

  if (typeof res.flushHeaders === "function") {
    res.flushHeaders();
  }

  const reader = response.body.getReader();
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) {
        break;
      }
      if (value && value.byteLength > 0) {
        if (!res.writableEnded) {
          res.write(value);
        }
      }
    }
  } finally {
    reader.releaseLock();
    if (!res.writableEnded) {
      res.end();
    }
  }
};

/**
 * Creates a Node.js `http.Server` serving the W3C Design Token System REST + SSE API.
 */
export const createW3cHttpServer = (
  adapter: W3cDesignTokenSystemAdapter
): Server => {
  return createServer((req, res) => {
    const abortController = new AbortController();
    req.on("close", () => {
      abortController.abort();
    });

    void (async () => {
      const traceId =
        (typeof req.headers["x-trace-id"] === "string"
          ? req.headers["x-trace-id"].trim()
          : "") || randomUUID();
      const correlationId =
        (typeof req.headers["x-correlation-id"] === "string"
          ? req.headers["x-correlation-id"].trim()
          : "") || randomUUID();

      try {
        const webRequest = await nodeIncomingToWebRequest(
          req,
          abortController.signal
        );
        const webResponse = await handleW3cHttpRequest(webRequest, adapter);
        await writeWebResponseToNode(webResponse, res);
      } catch (error) {
        const { statusCode, envelope } = toW3cErrorEnvelope(
          error,
          traceId,
          correlationId
        );
        if (!res.headersSent) {
          res.writeHead(statusCode, {
            "content-type": "application/json; charset=utf-8",
            "x-trace-id": traceId,
            "x-correlation-id": correlationId,
          });
        }
        if (!res.writableEnded) {
          res.end(JSON.stringify(envelope));
        }
      }
    })();
  });
};

export type StartW3cHttpServerOptions = {
  port?: number;
  host?: string;
  dataDir?: string;
  adapter?: W3cDesignTokenSystemAdapter;
};

export type StartedW3cHttpServer = {
  server: Server;
  adapter: W3cDesignTokenSystemAdapter;
  host: string;
  port: number;
  baseUrl: string;
  close: () => Promise<void>;
};

export const startW3cHttpServer = async (
  options?: StartW3cHttpServerOptions
): Promise<StartedW3cHttpServer> => {
  const host = options?.host ?? "127.0.0.1";
  const requestedPort = options?.port ?? 0;
  const adapter =
    options?.adapter ?? createDefaultW3cAdapter({ dataDir: options?.dataDir });
  const server = createW3cHttpServer(adapter);

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(requestedPort, host, () => {
      server.off("error", reject);
      resolve();
    });
  });

  const address = server.address() as AddressInfo;
  const actualPort = address.port;
  const baseUrl = `http://${host}:${actualPort}`;

  const close = async (): Promise<void> => {
    await new Promise<void>((resolve, reject) => {
      server.close((error) => {
        if (error) {
          reject(error);
          return;
        }
        resolve();
      });
    });
  };

  return {
    server,
    adapter,
    host,
    port: actualPort,
    baseUrl,
    close,
  };
};
