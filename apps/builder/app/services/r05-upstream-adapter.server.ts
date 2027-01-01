import {
  hmacSha256Hex,
  type TenantCircuitBreaker,
} from "./r05-batch1/resilience-and-crypto.server";

export interface UpstreamDispatchInput {
  readonly tenantId: string;
  readonly featureId: string;
  readonly operation: string;
  readonly envVarName: string;
  readonly payload: unknown;
  readonly signingSecret: string;
  readonly circuitBreaker: TenantCircuitBreaker;
  readonly timeoutMs?: number;
  readonly allowLoopback?: boolean;
  readonly fetchImpl?: typeof fetch;
  readonly envOverride?: Readonly<Record<string, string | undefined>>;
}

export interface UpstreamDispatchResult {
  readonly dispatched: boolean;
  readonly degraded: boolean;
  readonly mode: "upstream-live" | "unconfigured" | "degraded-fallback";
  readonly endpointUrl: string | null;
  readonly statusCode: number | null;
  readonly signatureHex: string | null;
  readonly latencyMs: number;
  readonly responseBody: unknown;
  readonly reason: string | null;
}

const BLOCKED_HOSTS = new Set([
  "169.254.169.254",
  "metadata.google.internal",
  "metadata",
]);

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "::1", "[::1]"]);

export const validateUpstreamUrl = (
  rawUrl: string,
  allowLoopback = false
):
  | { readonly ok: true; readonly url: URL }
  | { readonly ok: false; readonly reason: string } => {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return { ok: false, reason: "INVALID_UPSTREAM_URL" };
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    return { ok: false, reason: `DISALLOWED_PROTOCOL:${parsed.protocol}` };
  }
  const host = parsed.hostname.toLowerCase().replace(/\.$/, "");
  if (BLOCKED_HOSTS.has(host)) {
    return { ok: false, reason: "SSRF_METADATA_HOST_BLOCKED" };
  }
  if (parsed.username || parsed.password || parsed.hash) {
    return { ok: false, reason: "INVALID_UPSTREAM_URL" };
  }
  if (!allowLoopback && LOOPBACK_HOSTS.has(host)) {
    return { ok: false, reason: "SSRF_LOOPBACK_HOST_BLOCKED" };
  }
  const local = allowLoopback && LOOPBACK_HOSTS.has(host);
  if (parsed.protocol !== "https:" && !local) {
    return { ok: false, reason: "HTTPS_REQUIRED" };
  }
  return { ok: true, url: parsed };
};

export const dispatchSignedUpstream = async (
  input: UpstreamDispatchInput
): Promise<UpstreamDispatchResult> => {
  const startedAt = Date.now();
  const envSource = input.envOverride ?? process.env;
  const rawEndpoint = envSource[input.envVarName]?.trim() ?? "";

  if (rawEndpoint.length === 0) {
    return {
      dispatched: false,
      degraded: true,
      mode: "unconfigured",
      endpointUrl: null,
      statusCode: null,
      signatureHex: null,
      latencyMs: Date.now() - startedAt,
      responseBody: null,
      reason: `ENV_UNCONFIGURED:${input.envVarName}`,
    };
  }

  const validation = validateUpstreamUrl(
    rawEndpoint,
    input.allowLoopback === true
  );
  if (!validation.ok) {
    return {
      dispatched: false,
      degraded: true,
      mode: "degraded-fallback",
      endpointUrl: null,
      statusCode: null,
      signatureHex: null,
      latencyMs: Date.now() - startedAt,
      responseBody: null,
      reason: validation.reason,
    };
  }

  if (input.circuitBreaker.isOpen(input.tenantId)) {
    return {
      dispatched: false,
      degraded: true,
      mode: "degraded-fallback",
      endpointUrl: validation.url.origin,
      statusCode: null,
      signatureHex: null,
      latencyMs: Date.now() - startedAt,
      responseBody: null,
      reason: "CIRCUIT_BREAKER_OPEN",
    };
  }

  const timestamp = String(Date.now());
  const bodyString = JSON.stringify({
    tenantId: input.tenantId,
    featureId: input.featureId,
    operation: input.operation,
    payload: input.payload,
  });
  const signatureHex = hmacSha256Hex(
    `${timestamp}.${bodyString}`,
    input.signingSecret
  );
  const timeoutMs = input.timeoutMs ?? 5000;
  const fetcher = input.fetchImpl ?? fetch;

  try {
    const response = await fetcher(validation.url.toString(), {
      method: "POST",
      redirect: "error",
      headers: {
        "content-type": "application/json",
        "x-r05-feature-id": input.featureId,
        "x-r05-operation": input.operation,
        "x-r05-timestamp": timestamp,
        "x-r05-signature": `sha256=${signatureHex}`,
        "x-tenant-id": input.tenantId,
      },
      body: bodyString,
      signal: AbortSignal.timeout(timeoutMs),
    });

    const body = await response.text();
    const parsedBody: unknown = body.trim() ? JSON.parse(body) : null;
    if (!response.ok) {
      input.circuitBreaker.recordFailure(input.tenantId);
      return {
        dispatched: false,
        degraded: true,
        mode: "degraded-fallback",
        endpointUrl: validation.url.origin,
        statusCode: response.status,
        signatureHex,
        latencyMs: Date.now() - startedAt,
        responseBody: parsedBody,
        reason: `UPSTREAM_HTTP_${String(response.status)}`,
      };
    }

    input.circuitBreaker.recordSuccess(input.tenantId);
    return {
      dispatched: true,
      degraded: false,
      mode: "upstream-live",
      endpointUrl: validation.url.origin,
      statusCode: response.status,
      signatureHex,
      latencyMs: Date.now() - startedAt,
      responseBody: parsedBody,
      reason: null,
    };
  } catch (err) {
    input.circuitBreaker.recordFailure(input.tenantId);
    const message =
      err instanceof SyntaxError
        ? "INVALID_UPSTREAM_JSON"
        : err instanceof Error && err.name === "TimeoutError"
          ? "UPSTREAM_TIMEOUT"
          : "UPSTREAM_FETCH_ERROR";
    return {
      dispatched: false,
      degraded: true,
      mode: "degraded-fallback",
      endpointUrl: validation.url.origin,
      statusCode: null,
      signatureHex,
      latencyMs: Date.now() - startedAt,
      responseBody: null,
      reason: message,
    };
  }
};
