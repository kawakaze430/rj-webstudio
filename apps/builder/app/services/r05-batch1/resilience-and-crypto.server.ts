import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createHmac,
  randomBytes,
  randomUUID,
  timingSafeEqual,
} from "node:crypto";
import { performance } from "node:perf_hooks";

export const canonicalJson = (value: unknown): string => {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalJson(item)).join(",")}]`;
  }
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj).sort();
  return `{${keys
    .map((k) => `${JSON.stringify(k)}:${canonicalJson(obj[k])}`)
    .join(",")}}`;
};

export const sha256Canonical = (value: unknown): string =>
  createHash("sha256").update(canonicalJson(value), "utf8").digest("hex");

export const hmacSha256Hex = (value: string, secret: string): string =>
  createHmac("sha256", secret).update(value, "utf8").digest("hex");

export const verifyHmacConstantTime = (
  value: string,
  providedHex: string,
  secret: string
): boolean => {
  const expectedHex = hmacSha256Hex(value, secret);
  const a = Buffer.from(providedHex, "utf8");
  const b = Buffer.from(expectedHex, "utf8");
  if (a.length !== b.length) {
    return false;
  }
  return timingSafeEqual(a, b);
};

export const aes256GcmEncrypt = (
  plaintext: string,
  keySecret: string
): string => {
  const key = createHash("sha256").update(keySecret, "utf8").digest();
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const encrypted = Buffer.concat([
    cipher.update(plaintext, "utf8"),
    cipher.final(),
  ]);
  const tag = cipher.getAuthTag();
  return Buffer.concat([iv, tag, encrypted]).toString("base64url");
};

export const aes256GcmDecrypt = (
  ciphertextB64: string,
  keySecret: string
): string => {
  const key = createHash("sha256").update(keySecret, "utf8").digest();
  const raw = Buffer.from(ciphertextB64, "base64url");
  const iv = raw.subarray(0, 12);
  const tag = raw.subarray(12, 28);
  const encrypted = raw.subarray(28);
  const decipher = createDecipheriv("aes-256-gcm", key, iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(encrypted), decipher.final()]).toString(
    "utf8"
  );
};

export interface CloudEventEnvelope<T = unknown> {
  readonly specversion: "1.0";
  readonly id: string;
  readonly source: string;
  readonly type: string;
  readonly time: string;
  readonly subject: string;
  readonly datacontenttype: "application/json";
  readonly traceparent: string;
  readonly data: T;
}

export const buildCloudEvent = <T>(params: {
  readonly type: string;
  readonly source: string;
  readonly subject: string;
  readonly data: T;
  readonly traceparent?: string;
}): CloudEventEnvelope<T> => ({
  specversion: "1.0",
  id: randomUUID(),
  source: params.source,
  type: params.type,
  time: new Date().toISOString(),
  subject: params.subject,
  datacontenttype: "application/json",
  traceparent:
    params.traceparent ??
    `00-${randomBytes(16).toString("hex")}-${randomBytes(8).toString("hex")}-01`,
  data: params.data,
});

export interface SseProgressEvent {
  readonly event: string;
  readonly id: string;
  readonly data: unknown;
}

export const createSseProgressResponse = (
  events: readonly SseProgressEvent[]
): Response => {
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    start: (controller) => {
      for (const item of events) {
        const chunk = `id: ${item.id}\nevent: ${item.event}\ndata: ${JSON.stringify(item.data)}\n\n`;
        controller.enqueue(encoder.encode(chunk));
      }
      controller.close();
    },
  });
  return new Response(stream, {
    status: 200,
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-store",
      Connection: "keep-alive",
    },
  });
};

/**
 * Kahn's topological sort DAG validator. Returns { acyclic: true, order } or
 * { acyclic: false, cycleNodes } when any cycle is present.
 */
export const validateDagKahn = (
  nodes: readonly string[],
  edges: readonly { readonly from: string; readonly to: string }[]
):
  | { readonly acyclic: true; readonly order: readonly string[] }
  | { readonly acyclic: false; readonly cycleNodes: readonly string[] } => {
  const inDegree = new Map<string, number>();
  const adjacency = new Map<string, string[]>();
  for (const n of nodes) {
    inDegree.set(n, 0);
    adjacency.set(n, []);
  }
  for (const edge of edges) {
    if (!inDegree.has(edge.from)) {
      inDegree.set(edge.from, 0);
      adjacency.set(edge.from, []);
    }
    if (!inDegree.has(edge.to)) {
      inDegree.set(edge.to, 0);
      adjacency.set(edge.to, []);
    }
    adjacency.get(edge.from)?.push(edge.to);
    inDegree.set(edge.to, (inDegree.get(edge.to) ?? 0) + 1);
  }
  const queue: string[] = [];
  for (const [node, deg] of inDegree.entries()) {
    if (deg === 0) {
      queue.push(node);
    }
  }
  const order: string[] = [];
  while (queue.length > 0) {
    const current = queue.shift() as string;
    order.push(current);
    for (const next of adjacency.get(current) ?? []) {
      const nextDeg = (inDegree.get(next) ?? 1) - 1;
      inDegree.set(next, nextDeg);
      if (nextDeg === 0) {
        queue.push(next);
      }
    }
  }
  if (order.length !== inDegree.size) {
    const cycleNodes = [...inDegree.entries()]
      .filter(([, deg]) => deg > 0)
      .map(([n]) => n);
    return { acyclic: false, cycleNodes };
  }
  return { acyclic: true, order };
};

// One bucket is locked by the database for this request. Never retain its
// contents between requests or share a snapshot across tenants.
export class TenantCircuitBreaker {
  private failures: number[];
  private tenant?: string;
  private readonly threshold: number;
  private readonly windowMs: number;

  constructor(threshold = 5, windowMs = 30_000, failures: number[] = []) {
    this.threshold = threshold;
    this.windowMs = windowMs;
    this.failures = failures;
  }

  snapshot(tenantId: string, nowMs = Date.now()) {
    this.tenant ??= tenantId;
    if (tenantId !== this.tenant) {
      throw new Error("Circuit belongs to a different tenant.");
    }
    this.failures = this.failures.filter((t) => nowMs - t < this.windowMs);
    return [...this.failures];
  }

  recordFailure(tenantId: string, nowMs = Date.now()): boolean {
    this.snapshot(tenantId, nowMs);
    this.failures.push(nowMs);
    this.failures = this.failures.slice(-this.threshold);
    return this.failures.length >= this.threshold;
  }

  recordSuccess(tenantId: string): void {
    this.snapshot(tenantId);
    this.failures = [];
  }

  isOpen(tenantId: string, nowMs = Date.now()): boolean {
    return this.snapshot(tenantId, nowMs).length >= this.threshold;
  }
}

export class TenantRateLimiter {
  private readonly capacity: number;
  private readonly refillPerSec: number;
  private readonly tenant: string;
  private tokens: number;
  private lastRefillMs: number;
  private prepaid = 0;

  constructor(
    tenantId: string,
    tokens: number,
    refillAt: Date,
    capacity = 60,
    refillPerSec = 10
  ) {
    this.tenant = tenantId;
    this.capacity = capacity;
    this.refillPerSec = refillPerSec;
    this.tokens = tokens;
    this.lastRefillMs = refillAt.getTime();
  }

  // Reserve one unit even for replays and malformed requests. Existing
  // handlers charge their actual cost against this reservation.
  reserve(tenantId: string, nowMs = Date.now()) {
    const result = this.consume(tenantId, 1, nowMs);
    this.prepaid = result.allowed ? 1 : 0;
    return result.allowed;
  }

  consume(tenantId: string, cost = 1, nowMs = Date.now()) {
    if (tenantId !== this.tenant || !Number.isFinite(cost) || cost <= 0) {
      throw new Error("Invalid tenant or rate limit cost.");
    }
    const elapsed = Math.max(0, nowMs - this.lastRefillMs) / 1000;
    this.lastRefillMs = Math.max(this.lastRefillMs, nowMs);
    this.tokens = Math.min(
      this.capacity,
      this.tokens + elapsed * this.refillPerSec
    );
    const charge = Math.max(0, cost - this.prepaid);
    this.prepaid = 0;
    const allowed = this.tokens >= charge;
    if (allowed) {
      this.tokens -= charge;
    }
    return { allowed, remaining: Math.floor(this.tokens) };
  }

  snapshot() {
    return { tokens: this.tokens, refillAt: new Date(this.lastRefillMs) };
  }
}

export const measureServerMs = (startMs: number): number =>
  Number((performance.now() - startMs).toFixed(3));
