import {
  createHash,
  createHmac,
  createSign,
  createVerify,
  randomUUID,
  timingSafeEqual,
} from "node:crypto";
import { performance } from "node:perf_hooks";

export const FEATURE_ID = "R05-F26" as const;
export const OWNERSHIP_CONTRACT = "OWN-18" as const;
export const RPC_CONTRACT_VERSION = "contracts.download.rpc.v1" as const;
export const ROUTE_PATH =
  "/api/v2/rj_webstudio/r25-branded-email-edge-inbound-reply-pipe" as const;
export const ENTITY_NAME = "rj_webstudio_comms_delivery_log_f26" as const;
export const CLOUD_EVENT_TYPE =
  "com.atelier.r05.r25_branded_email_edge_inbound_reply_pipe.v1" as const;
export const ENQUEUE_SLA_MS = 120 as const;

export type MtaStsMode = "enforce" | "testing" | "none";
export type EmailOperation = "outbound_dispatch" | "inbound_reply";
export type DkimAlgorithm = "rsa-sha256" | "hmac-sha256";
export type DeliveryStatus =
  | "dispatched"
  | "queued_degraded"
  | "inbound_ingested";

export interface AuthContext {
  readonly tenantId: string;
  readonly actorId: string;
  readonly roles: readonly string[];
}

export interface BrandedEmailRpcPayload {
  readonly contract: typeof RPC_CONTRACT_VERSION;
  readonly operation: EmailOperation;
  readonly tenantId: string;
  readonly actorId: string;
  readonly fromDomain: string;
  readonly to: string;
  readonly subject: string;
  readonly htmlBody: string;
  readonly textBody: string;
  readonly threadId: string;
  readonly mtaStsMode: MtaStsMode;
  readonly idempotencyKey: string;
  readonly dkimSelector?: string;
  readonly replyDomain?: string;
  readonly mtaStsMaxAgeSeconds?: number;
  readonly fromAddress?: string;
}

export interface ValidationIssue {
  readonly field: string;
  readonly message: string;
}

export interface SchemaValidationResult {
  readonly valid: boolean;
  readonly data?: BrandedEmailRpcPayload;
  readonly issues: readonly ValidationIssue[];
}

export interface MtaStsValidationResult {
  readonly valid: boolean;
  readonly domain: string;
  readonly mode: MtaStsMode;
  readonly maxAgeSeconds: number;
  readonly tlsRequired: boolean;
  readonly policyId: string;
  readonly code?:
    | "MTA_STS_POLICY_VIOLATION"
    | "INVALID_DOMAIN"
    | "INVALID_MAX_AGE";
  readonly reason?: string;
  readonly warning?: string;
}

export interface DkimSignInput {
  readonly fromDomain: string;
  readonly selector: string;
  readonly from: string;
  readonly to: string;
  readonly subject: string;
  readonly replyTo: string;
  readonly threadId: string;
  readonly tenantId: string;
  readonly htmlBody: string;
  readonly textBody: string;
  readonly timestampSec?: number;
  readonly algorithm?: DkimAlgorithm;
  readonly privateKeyPem?: string;
  readonly hmacSecret?: string;
}

export interface DkimSignatureEnvelope {
  readonly algorithm: DkimAlgorithm;
  readonly domain: string;
  readonly selector: string;
  readonly timestampSec: number;
  readonly signedHeaders: readonly string[];
  readonly bodyHash: string;
  readonly signature: string;
  readonly headerValue: string;
}

export interface MintReplyAddressInput {
  readonly tenantId: string;
  readonly threadId: string;
  readonly replyDomain: string;
  readonly secret: string;
  readonly expiresAtMs?: number;
}

export interface MintedReplyAddress {
  readonly replyToAddress: string;
  readonly token: string;
  readonly tenantId: string;
  readonly threadId: string;
  readonly expiresAtMs: number;
}

export interface VerifiedInboundReplyToken {
  readonly valid: boolean;
  readonly tenantId?: string;
  readonly threadId?: string;
  readonly expiresAtMs?: number;
  readonly code?:
    | "MALFORMED_REPLY_TOKEN"
    | "FORGED_REPLY_TOKEN"
    | "EXPIRED_REPLY_TOKEN";
  readonly reason?: string;
}

export interface CommsDeliveryLogRecord {
  readonly entity: typeof ENTITY_NAME;
  readonly deliveryId: string;
  readonly contract: typeof RPC_CONTRACT_VERSION;
  readonly operation: EmailOperation;
  readonly tenantId: string;
  readonly actorId: string;
  readonly threadId: string;
  readonly fromDomain: string;
  readonly fromAddress: string;
  readonly to: string;
  readonly replyToAddress?: string;
  readonly subject: string;
  readonly mtaStsMode: MtaStsMode;
  readonly mtaStsPolicyId: string;
  readonly dkim?: DkimSignatureEnvelope;
  readonly status: DeliveryStatus;
  readonly degraded: boolean;
  readonly queuedForRelay: boolean;
  readonly fallbackReason?: string;
  readonly idempotencyKey: string;
  readonly enqueueLatencyMs: number;
  readonly createdAt: string;
}

export interface CloudEventEnvelope {
  readonly specversion: "1.0";
  readonly id: string;
  readonly source: typeof ROUTE_PATH;
  readonly type: typeof CLOUD_EVENT_TYPE;
  readonly time: string;
  readonly datacontenttype: "application/json";
  readonly subject: string;
  readonly data: {
    readonly entity: typeof ENTITY_NAME;
    readonly featureId: typeof FEATURE_ID;
    readonly ownership: typeof OWNERSHIP_CONTRACT;
    readonly operation: EmailOperation;
    readonly deliveryId: string;
    readonly tenantId: string;
    readonly actorId: string;
    readonly threadId: string;
    readonly fromDomain: string;
    readonly status: DeliveryStatus;
    readonly degraded: boolean;
    readonly queuedForRelay: boolean;
    readonly dkimSigned: boolean;
    readonly mtaStsMode: MtaStsMode;
    readonly enqueueLatencyMs: number;
  };
}

export interface RelayTransportResult {
  readonly ok: boolean;
  readonly providerMessageId?: string;
  readonly reason?: string;
}

export type RelayTransport = (
  record: CommsDeliveryLogRecord
) => Promise<RelayTransportResult>;

export type CloudEventEmitter = (event: CloudEventEnvelope) => void;

export interface AdapterSuccessResponse {
  readonly ok: true;
  readonly statusCode: 200 | 201 | 202;
  readonly featureId: typeof FEATURE_ID;
  readonly contract: typeof RPC_CONTRACT_VERSION;
  readonly entity: typeof ENTITY_NAME;
  readonly idempotentReplay: boolean;
  readonly degraded: boolean;
  readonly queuedForRelay: boolean;
  readonly enqueueLatencyMs: number;
  readonly record: CommsDeliveryLogRecord;
  readonly event?: CloudEventEnvelope;
}

export interface AdapterErrorResponse {
  readonly ok: false;
  readonly statusCode: 400 | 401 | 403 | 405 | 409;
  readonly featureId: typeof FEATURE_ID;
  readonly contract: typeof RPC_CONTRACT_VERSION;
  readonly code:
    | "SCHEMA_VALIDATION_FAILED"
    | "MTA_STS_POLICY_VIOLATION"
    | "UNAUTHORIZED"
    | "TENANT_ACCESS_DENIED"
    | "INVALID_REPLY_TOKEN"
    | "IDEMPOTENCY_CONFLICT"
    | "METHOD_NOT_ALLOWED";
  readonly message: string;
  readonly issues?: readonly ValidationIssue[];
}

export type AdapterActionResult = AdapterSuccessResponse | AdapterErrorResponse;

export interface AdapterQueryResult {
  readonly ok: true;
  readonly statusCode: 200;
  readonly featureId: typeof FEATURE_ID;
  readonly contract: typeof RPC_CONTRACT_VERSION;
  readonly entity: typeof ENTITY_NAME;
  readonly tenantId: string;
  readonly total: number;
  readonly queuedCount: number;
  readonly records: readonly CommsDeliveryLogRecord[];
}

interface IdempotencyEntry {
  readonly fingerprint: string;
  readonly response: AdapterSuccessResponse;
}

export interface BrandedEmailAdapterOptions {
  readonly replyTokenSecret?: string;
  readonly dkimHmacSecret?: string;
  readonly dkimPrivateKeyPem?: string;
  readonly defaultDkimSelector?: string;
  readonly replyTokenTtlMs?: number;
  readonly relayTransport?: RelayTransport;
  readonly eventEmitter?: CloudEventEmitter;
  readonly store?: CommsDeliveryLogStore;
  readonly now?: () => number;
}

const DOMAIN_REGEX =
  /^(?=.{3,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;
const EMAIL_REGEX =
  /^[a-zA-Z0-9.!#$%&'*+/=?^_`{|}~-]{1,256}@[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?(?:\.[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)+$/;
const IDENTIFIER_REGEX = /^[a-zA-Z0-9_.:@-]{2,128}$/;
const THREAD_ID_REGEX = /^[a-zA-Z0-9_-]{2,96}$/;
const SELECTOR_REGEX = /^[a-z0-9][a-z0-9_-]{0,62}$/;
const HEADER_INJECTION_REGEX = /[\r\n]/;

const DEFAULT_REPLY_TOKEN_SECRET = "r25-dev-reply-token-hmac-secret-v1";
const DEFAULT_DKIM_HMAC_SECRET = "r25-dev-dkim-hmac-secret-v1";
const DEFAULT_REPLY_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const MIN_MTA_STS_MAX_AGE_SECONDS = 86_400;
const MAX_MTA_STS_MAX_AGE_SECONDS = 31_557_600;
const DEFAULT_MTA_STS_MAX_AGE_SECONDS = 604_800;

const isRecord = (value: unknown): value is Record<string, unknown> => {
  return typeof value === "object" && value !== null && !Array.isArray(value);
};

const isNonEmptyString = (value: unknown): value is string => {
  return typeof value === "string" && value.trim().length > 0;
};

const normalizeBodyForDkim = (htmlBody: string, textBody: string): string => {
  const combined = `${textBody}\r\n--r25-boundary--\r\n${htmlBody}`;
  const lines = combined.replace(/\r?\n/g, "\r\n").split("\r\n");
  const relaxedLines = lines.map((line) => {
    return line.replace(/[ \t]+/g, " ").replace(/[ \t]+$/, "");
  });
  let endIndex = relaxedLines.length;
  while (endIndex > 0 && relaxedLines[endIndex - 1] === "") {
    endIndex -= 1;
  }
  return `${relaxedLines.slice(0, endIndex).join("\r\n")}\r\n`;
};

const buildDkimSigningString = (
  headers: ReadonlyArray<readonly [string, string]>,
  headerPrefix: string
): string => {
  const canonicalHeaders = headers.map(([key, value]) => {
    const relaxedVal = value.trim().replace(/[ \t]+/g, " ");
    return `${key.toLowerCase()}:${relaxedVal}`;
  });
  return `${canonicalHeaders.join("\r\n")}\r\n${headerPrefix}`;
};

export const validateOwn18Payload = (
  input: unknown
): SchemaValidationResult => {
  const issues: ValidationIssue[] = [];

  if (!isRecord(input)) {
    return {
      valid: false,
      issues: [{ field: "$", message: "Payload must be a JSON object" }],
    };
  }

  const contract = input["contract"];
  if (contract !== RPC_CONTRACT_VERSION) {
    issues.push({
      field: "contract",
      message: `Expected "${RPC_CONTRACT_VERSION}" (${OWNERSHIP_CONTRACT})`,
    });
  }

  const rawOperation = input["operation"] ?? "outbound_dispatch";
  if (
    rawOperation !== "outbound_dispatch" &&
    rawOperation !== "inbound_reply"
  ) {
    issues.push({
      field: "operation",
      message: 'Operation must be "outbound_dispatch" or "inbound_reply"',
    });
  }

  const tenantId = input["tenantId"];
  if (!isNonEmptyString(tenantId) || !IDENTIFIER_REGEX.test(tenantId.trim())) {
    issues.push({
      field: "tenantId",
      message: "tenantId must be 2-128 valid identifier characters",
    });
  }

  const actorId = input["actorId"];
  if (!isNonEmptyString(actorId) || !IDENTIFIER_REGEX.test(actorId.trim())) {
    issues.push({
      field: "actorId",
      message: "actorId must be 2-128 valid identifier characters",
    });
  }

  const fromDomain = input["fromDomain"];
  const normalizedDomain =
    typeof fromDomain === "string" ? fromDomain.trim().toLowerCase() : "";
  if (!DOMAIN_REGEX.test(normalizedDomain)) {
    issues.push({
      field: "fromDomain",
      message: "fromDomain must be a valid fully-qualified domain name",
    });
  }

  const to = input["to"];
  if (
    !isNonEmptyString(to) ||
    HEADER_INJECTION_REGEX.test(to) ||
    !EMAIL_REGEX.test(to.trim())
  ) {
    issues.push({
      field: "to",
      message: "to must be a valid recipient email address without CR/LF",
    });
  }

  const subject = input["subject"];
  if (
    !isNonEmptyString(subject) ||
    subject.trim().length > 256 ||
    HEADER_INJECTION_REGEX.test(subject)
  ) {
    issues.push({
      field: "subject",
      message: "subject must be 1-256 characters with no CR/LF injection",
    });
  }

  const htmlBody = input["htmlBody"];
  if (typeof htmlBody !== "string" || htmlBody.length > 524_288) {
    issues.push({
      field: "htmlBody",
      message: "htmlBody must be a string up to 512KB",
    });
  } else if (
    rawOperation === "outbound_dispatch" &&
    htmlBody.trim().length === 0
  ) {
    issues.push({
      field: "htmlBody",
      message: "htmlBody is required for outbound_dispatch",
    });
  }

  const textBody = input["textBody"];
  if (!isNonEmptyString(textBody) || textBody.length > 524_288) {
    issues.push({
      field: "textBody",
      message: "textBody must be a non-empty string up to 512KB",
    });
  }

  const threadId = input["threadId"];
  if (!isNonEmptyString(threadId) || !THREAD_ID_REGEX.test(threadId.trim())) {
    issues.push({
      field: "threadId",
      message:
        "threadId must be 2-96 alphanumeric, underscore, or hyphen characters",
    });
  }

  const mtaStsMode = input["mtaStsMode"];
  if (
    mtaStsMode !== "enforce" &&
    mtaStsMode !== "testing" &&
    mtaStsMode !== "none"
  ) {
    issues.push({
      field: "mtaStsMode",
      message: 'mtaStsMode must be "enforce", "testing", or "none"',
    });
  }

  const idempotencyKey = input["idempotencyKey"];
  if (
    !isNonEmptyString(idempotencyKey) ||
    idempotencyKey.trim().length < 8 ||
    idempotencyKey.trim().length > 128
  ) {
    issues.push({
      field: "idempotencyKey",
      message: "idempotencyKey must be 8-128 non-empty characters",
    });
  }

  const dkimSelector = input["dkimSelector"];
  if (dkimSelector !== undefined) {
    if (
      typeof dkimSelector !== "string" ||
      !SELECTOR_REGEX.test(dkimSelector.trim().toLowerCase())
    ) {
      issues.push({
        field: "dkimSelector",
        message: "dkimSelector must be a valid DNS selector label",
      });
    }
  }

  const replyDomain = input["replyDomain"];
  if (replyDomain !== undefined) {
    if (
      typeof replyDomain !== "string" ||
      !DOMAIN_REGEX.test(replyDomain.trim().toLowerCase())
    ) {
      issues.push({
        field: "replyDomain",
        message: "replyDomain must be a valid fully-qualified domain name",
      });
    }
  }

  const mtaStsMaxAgeSeconds = input["mtaStsMaxAgeSeconds"];
  if (mtaStsMaxAgeSeconds !== undefined) {
    if (
      typeof mtaStsMaxAgeSeconds !== "number" ||
      !Number.isInteger(mtaStsMaxAgeSeconds) ||
      mtaStsMaxAgeSeconds < 0
    ) {
      issues.push({
        field: "mtaStsMaxAgeSeconds",
        message: "mtaStsMaxAgeSeconds must be a non-negative integer",
      });
    }
  }

  const fromAddress = input["fromAddress"];
  if (fromAddress !== undefined) {
    if (
      !isNonEmptyString(fromAddress) ||
      HEADER_INJECTION_REGEX.test(fromAddress) ||
      !EMAIL_REGEX.test(fromAddress.trim())
    ) {
      issues.push({
        field: "fromAddress",
        message: "fromAddress must be a valid email address without CR/LF",
      });
    }
  }

  if (issues.length > 0) {
    return { valid: false, issues };
  }

  return {
    valid: true,
    issues: [],
    data: {
      contract: RPC_CONTRACT_VERSION,
      operation: rawOperation as EmailOperation,
      tenantId: (tenantId as string).trim(),
      actorId: (actorId as string).trim(),
      fromDomain: normalizedDomain,
      to: (to as string).trim(),
      subject: (subject as string).trim(),
      htmlBody: htmlBody as string,
      textBody: textBody as string,
      threadId: (threadId as string).trim(),
      mtaStsMode: mtaStsMode as MtaStsMode,
      idempotencyKey: (idempotencyKey as string).trim(),
      dkimSelector:
        typeof dkimSelector === "string"
          ? dkimSelector.trim().toLowerCase()
          : undefined,
      replyDomain:
        typeof replyDomain === "string"
          ? replyDomain.trim().toLowerCase()
          : undefined,
      mtaStsMaxAgeSeconds:
        typeof mtaStsMaxAgeSeconds === "number"
          ? mtaStsMaxAgeSeconds
          : undefined,
      fromAddress:
        typeof fromAddress === "string" ? fromAddress.trim() : undefined,
    },
  };
};

export const validateMtaStsPolicy = (
  domain: string,
  mode: MtaStsMode,
  maxAgeSeconds: number = DEFAULT_MTA_STS_MAX_AGE_SECONDS
): MtaStsValidationResult => {
  const normalizedDomain = domain.trim().toLowerCase();
  const policyId = createHash("sha256")
    .update(`mta-sts:${normalizedDomain}:${mode}:${maxAgeSeconds}`)
    .digest("hex")
    .slice(0, 16);

  if (!DOMAIN_REGEX.test(normalizedDomain)) {
    return {
      valid: false,
      domain: normalizedDomain,
      mode,
      maxAgeSeconds,
      tlsRequired: false,
      policyId,
      code: "INVALID_DOMAIN",
      reason: `Invalid branded sender domain "${domain}"`,
    };
  }

  if (mode === "none") {
    return {
      valid: false,
      domain: normalizedDomain,
      mode,
      maxAgeSeconds,
      tlsRequired: false,
      policyId,
      code: "MTA_STS_POLICY_VIOLATION",
      reason:
        'MTA-STS mode "none" is disallowed for R25 branded email relay; use "enforce" or "testing"',
    };
  }

  if (
    !Number.isInteger(maxAgeSeconds) ||
    maxAgeSeconds < MIN_MTA_STS_MAX_AGE_SECONDS ||
    maxAgeSeconds > MAX_MTA_STS_MAX_AGE_SECONDS
  ) {
    return {
      valid: false,
      domain: normalizedDomain,
      mode,
      maxAgeSeconds,
      tlsRequired: false,
      policyId,
      code: "INVALID_MAX_AGE",
      reason: `MTA-STS max_age must be between ${MIN_MTA_STS_MAX_AGE_SECONDS} and ${MAX_MTA_STS_MAX_AGE_SECONDS} seconds`,
    };
  }

  return {
    valid: true,
    domain: normalizedDomain,
    mode,
    maxAgeSeconds,
    tlsRequired: true,
    policyId,
    warning:
      mode === "testing"
        ? "MTA-STS policy is running in testing mode; promote to enforce for strict TLS"
        : undefined,
  };
};

export const signDkimEnvelope = (
  input: DkimSignInput
): DkimSignatureEnvelope => {
  const algorithm: DkimAlgorithm =
    input.algorithm ?? (input.privateKeyPem ? "rsa-sha256" : "hmac-sha256");
  const timestampSec = input.timestampSec ?? Math.floor(Date.now() / 1000);
  const canonicalBody = normalizeBodyForDkim(input.htmlBody, input.textBody);
  const bodyHash = createHash("sha256").update(canonicalBody).digest("base64");

  const headerPairs: ReadonlyArray<readonly [string, string]> = [
    ["from", input.from],
    ["to", input.to],
    ["subject", input.subject],
    ["reply-to", input.replyTo],
    ["x-r25-thread-id", input.threadId],
    ["x-r25-tenant-id", input.tenantId],
  ];
  const signedHeaders = headerPairs.map(([key]) => key);
  const headerPrefix = `dkim-signature:v=1; a=${algorithm}; c=relaxed/relaxed; d=${input.fromDomain}; s=${input.selector}; t=${timestampSec}; h=${signedHeaders.join(":")}; bh=${bodyHash}; b=`;
  const signingInput = buildDkimSigningString(headerPairs, headerPrefix);

  let signature: string;
  if (algorithm === "rsa-sha256") {
    if (!input.privateKeyPem) {
      throw new Error(
        "RSA private key PEM is required for rsa-sha256 DKIM signing"
      );
    }
    const signer = createSign("RSA-SHA256");
    signer.update(signingInput);
    signer.end();
    signature = signer.sign(input.privateKeyPem, "base64");
  } else {
    const secret = input.hmacSecret ?? DEFAULT_DKIM_HMAC_SECRET;
    signature = createHmac("sha256", secret)
      .update(signingInput)
      .digest("base64");
  }

  const headerValue = `v=1; a=${algorithm}; c=relaxed/relaxed; d=${input.fromDomain}; s=${input.selector}; t=${timestampSec}; h=${signedHeaders.join(":")}; bh=${bodyHash}; b=${signature}`;

  return {
    algorithm,
    domain: input.fromDomain,
    selector: input.selector,
    timestampSec,
    signedHeaders,
    bodyHash,
    signature,
    headerValue,
  };
};

export const verifyDkimEnvelope = (
  envelope: DkimSignatureEnvelope,
  input: Omit<DkimSignInput, "privateKeyPem"> & {
    readonly publicKeyPem?: string;
    readonly hmacSecret?: string;
  }
): boolean => {
  const canonicalBody = normalizeBodyForDkim(input.htmlBody, input.textBody);
  const expectedBodyHash = createHash("sha256")
    .update(canonicalBody)
    .digest("base64");
  if (expectedBodyHash !== envelope.bodyHash) {
    return false;
  }

  const headerPairs: ReadonlyArray<readonly [string, string]> = [
    ["from", input.from],
    ["to", input.to],
    ["subject", input.subject],
    ["reply-to", input.replyTo],
    ["x-r25-thread-id", input.threadId],
    ["x-r25-tenant-id", input.tenantId],
  ];
  const headerPrefix = `dkim-signature:v=1; a=${envelope.algorithm}; c=relaxed/relaxed; d=${envelope.domain}; s=${envelope.selector}; t=${envelope.timestampSec}; h=${envelope.signedHeaders.join(":")}; bh=${envelope.bodyHash}; b=`;
  const signingInput = buildDkimSigningString(headerPairs, headerPrefix);

  if (envelope.algorithm === "rsa-sha256") {
    if (!input.publicKeyPem) {
      return false;
    }
    const verifier = createVerify("RSA-SHA256");
    verifier.update(signingInput);
    verifier.end();
    return verifier.verify(input.publicKeyPem, envelope.signature, "base64");
  }

  const secret = input.hmacSecret ?? DEFAULT_DKIM_HMAC_SECRET;
  const expectedSig = createHmac("sha256", secret)
    .update(signingInput)
    .digest();
  const providedSig = Buffer.from(envelope.signature, "base64");
  if (expectedSig.length !== providedSig.length) {
    return false;
  }
  return timingSafeEqual(expectedSig, providedSig);
};

export const mintReplyAddress = (
  input: MintReplyAddressInput
): MintedReplyAddress => {
  const normalizedDomain = input.replyDomain.trim().toLowerCase();
  if (!DOMAIN_REGEX.test(normalizedDomain)) {
    throw new Error(`Invalid reply domain: ${input.replyDomain}`);
  }
  const expiresAtMs = input.expiresAtMs ?? Date.now() + DEFAULT_REPLY_TTL_MS;
  const payloadJson = JSON.stringify({
    v: 1,
    t: input.tenantId,
    th: input.threadId,
    exp: expiresAtMs,
  });
  const payloadB64 = Buffer.from(payloadJson, "utf8").toString("base64url");
  const sigB64 = createHmac("sha256", input.secret)
    .update(payloadB64)
    .digest("base64url");
  const token = `${payloadB64}.${sigB64}`;
  const replyToAddress = `reply+${token}@${normalizedDomain}`;

  return {
    replyToAddress,
    token,
    tenantId: input.tenantId,
    threadId: input.threadId,
    expiresAtMs,
  };
};

const extractReplyToken = (replyAddressOrToken: string): string | null => {
  const trimmed = replyAddressOrToken.trim();
  const atIndex = trimmed.indexOf("@");
  if (atIndex === -1) {
    return trimmed.length > 0 ? trimmed : null;
  }
  const localPart = trimmed.slice(0, atIndex);
  if (!localPart.toLowerCase().startsWith("reply+")) {
    return null;
  }
  const token = localPart.slice("reply+".length);
  return token.length > 0 ? token : null;
};

export const verifyInboundReplyToken = (
  replyAddressOrToken: string,
  secret: string,
  nowMs: number = Date.now()
): VerifiedInboundReplyToken => {
  const token = extractReplyToken(replyAddressOrToken);
  if (token === null) {
    return {
      valid: false,
      code: "MALFORMED_REPLY_TOKEN",
      reason: "Reply-to address does not contain a signed reply+ token",
    };
  }

  const parts = token.split(".");
  if (parts.length !== 2 || parts[0].length === 0 || parts[1].length === 0) {
    return {
      valid: false,
      code: "MALFORMED_REPLY_TOKEN",
      reason: "Reply token must be formatted as <payload>.<signature>",
    };
  }

  const [payloadB64, sigB64] = parts;
  const expectedSig = createHmac("sha256", secret).update(payloadB64).digest();
  let providedSig: Buffer;
  try {
    providedSig = Buffer.from(sigB64, "base64url");
  } catch {
    return {
      valid: false,
      code: "FORGED_REPLY_TOKEN",
      reason: "Reply token signature encoding is invalid",
    };
  }

  if (
    expectedSig.length !== providedSig.length ||
    !timingSafeEqual(expectedSig, providedSig)
  ) {
    return {
      valid: false,
      code: "FORGED_REPLY_TOKEN",
      reason: "Reply token HMAC signature verification failed",
    };
  }

  let parsed: unknown;
  try {
    const decoded = Buffer.from(payloadB64, "base64url").toString("utf8");
    parsed = JSON.parse(decoded);
  } catch {
    return {
      valid: false,
      code: "MALFORMED_REPLY_TOKEN",
      reason: "Reply token payload could not be decoded",
    };
  }

  if (!isRecord(parsed)) {
    return {
      valid: false,
      code: "MALFORMED_REPLY_TOKEN",
      reason: "Reply token payload must be a JSON object",
    };
  }

  const version = parsed["v"];
  const tenantId = parsed["t"];
  const threadId = parsed["th"];
  const expiresAtMs = parsed["exp"];

  if (
    version !== 1 ||
    !isNonEmptyString(tenantId) ||
    !isNonEmptyString(threadId) ||
    typeof expiresAtMs !== "number" ||
    !Number.isFinite(expiresAtMs)
  ) {
    return {
      valid: false,
      code: "MALFORMED_REPLY_TOKEN",
      reason: "Reply token payload is missing required routing claims",
    };
  }

  if (expiresAtMs <= nowMs) {
    return {
      valid: false,
      code: "EXPIRED_REPLY_TOKEN",
      reason: "Reply token has expired",
    };
  }

  return {
    valid: true,
    tenantId,
    threadId,
    expiresAtMs,
  };
};

const computePayloadFingerprint = (payload: BrandedEmailRpcPayload): string => {
  const canonical = JSON.stringify({
    operation: payload.operation,
    tenantId: payload.tenantId,
    actorId: payload.actorId,
    fromDomain: payload.fromDomain,
    to: payload.to,
    subject: payload.subject,
    htmlBody: payload.htmlBody,
    textBody: payload.textBody,
    threadId: payload.threadId,
    mtaStsMode: payload.mtaStsMode,
    dkimSelector: payload.dkimSelector ?? null,
    replyDomain: payload.replyDomain ?? null,
    fromAddress: payload.fromAddress ?? null,
  });
  return createHash("sha256").update(canonical).digest("hex");
};

export class CommsDeliveryLogStore {
  private readonly recordsById: Map<string, CommsDeliveryLogRecord>;
  private readonly recordsByTenant: Map<string, CommsDeliveryLogRecord[]>;
  private readonly idempotencyIndex: Map<string, IdempotencyEntry>;
  private readonly degradedQueue: CommsDeliveryLogRecord[];

  constructor() {
    this.recordsById = new Map<string, CommsDeliveryLogRecord>();
    this.recordsByTenant = new Map<string, CommsDeliveryLogRecord[]>();
    this.idempotencyIndex = new Map<string, IdempotencyEntry>();
    this.degradedQueue = [];
  }

  append(record: CommsDeliveryLogRecord): void {
    this.recordsById.set(record.deliveryId, record);
    const tenantBucket = this.recordsByTenant.get(record.tenantId);
    if (tenantBucket) {
      tenantBucket.push(record);
    } else {
      this.recordsByTenant.set(record.tenantId, [record]);
    }
    if (record.queuedForRelay) {
      this.degradedQueue.push(record);
    }
  }

  getById(deliveryId: string): CommsDeliveryLogRecord | undefined {
    return this.recordsById.get(deliveryId);
  }

  listByTenant(tenantId: string): readonly CommsDeliveryLogRecord[] {
    const bucket = this.recordsByTenant.get(tenantId);
    return bucket ? [...bucket] : [];
  }

  listQueuedForRelay(tenantId?: string): readonly CommsDeliveryLogRecord[] {
    if (tenantId === undefined) {
      return [...this.degradedQueue];
    }
    return this.degradedQueue.filter((item) => item.tenantId === tenantId);
  }

  getIdempotencyEntry(
    tenantId: string,
    idempotencyKey: string
  ): IdempotencyEntry | undefined {
    return this.idempotencyIndex.get(`${tenantId}:${idempotencyKey}`);
  }

  setIdempotencyEntry(
    tenantId: string,
    idempotencyKey: string,
    entry: IdempotencyEntry
  ): void {
    this.idempotencyIndex.set(`${tenantId}:${idempotencyKey}`, entry);
  }

  clear(): void {
    this.recordsById.clear();
    this.recordsByTenant.clear();
    this.idempotencyIndex.clear();
    this.degradedQueue.length = 0;
  }
}

const defaultRelayTransport: RelayTransport = async (record) => {
  return {
    ok: true,
    providerMessageId: `r25-msg-${record.deliveryId}`,
  };
};

export class BrandedEmailEdgeAdapter {
  private readonly replyTokenSecret: string;
  private readonly dkimHmacSecret: string;
  private readonly dkimPrivateKeyPem?: string;
  private readonly defaultDkimSelector: string;
  private readonly replyTokenTtlMs: number;
  private relayTransport: RelayTransport;
  private readonly eventEmitter?: CloudEventEmitter;
  private readonly store: CommsDeliveryLogStore;
  private readonly now: () => number;
  private readonly emittedEvents: CloudEventEnvelope[];

  constructor(options: BrandedEmailAdapterOptions = {}) {
    this.replyTokenSecret =
      options.replyTokenSecret ?? DEFAULT_REPLY_TOKEN_SECRET;
    this.dkimHmacSecret = options.dkimHmacSecret ?? DEFAULT_DKIM_HMAC_SECRET;
    this.dkimPrivateKeyPem = options.dkimPrivateKeyPem;
    this.defaultDkimSelector = options.defaultDkimSelector ?? "r25";
    this.replyTokenTtlMs = options.replyTokenTtlMs ?? DEFAULT_REPLY_TTL_MS;
    this.relayTransport = options.relayTransport ?? defaultRelayTransport;
    this.eventEmitter = options.eventEmitter;
    this.store = options.store ?? new CommsDeliveryLogStore();
    this.now = options.now ?? (() => Date.now());
    this.emittedEvents = [];
  }

  getStore(): CommsDeliveryLogStore {
    return this.store;
  }

  getEmittedEvents(): readonly CloudEventEnvelope[] {
    return [...this.emittedEvents];
  }

  setRelayTransport(transport: RelayTransport): void {
    this.relayTransport = transport;
  }

  mintTenantReplyAddress(
    tenantId: string,
    threadId: string,
    replyDomain: string,
    expiresAtMs?: number
  ): MintedReplyAddress {
    return mintReplyAddress({
      tenantId,
      threadId,
      replyDomain,
      secret: this.replyTokenSecret,
      expiresAtMs: expiresAtMs ?? this.now() + this.replyTokenTtlMs,
    });
  }

  verifyReplyAddress(replyAddressOrToken: string): VerifiedInboundReplyToken {
    return verifyInboundReplyToken(
      replyAddressOrToken,
      this.replyTokenSecret,
      this.now()
    );
  }

  queryDeliveryLogs(
    auth: AuthContext,
    requestedTenantId?: string,
    deliveryId?: string
  ): AdapterQueryResult | AdapterErrorResponse {
    if (!isNonEmptyString(auth.tenantId) || !isNonEmptyString(auth.actorId)) {
      return {
        ok: false,
        statusCode: 401,
        featureId: FEATURE_ID,
        contract: RPC_CONTRACT_VERSION,
        code: "UNAUTHORIZED",
        message: "Authenticated tenantId and actorId are required",
      };
    }

    const targetTenantId = requestedTenantId ?? auth.tenantId;
    if (targetTenantId !== auth.tenantId) {
      return {
        ok: false,
        statusCode: 403,
        featureId: FEATURE_ID,
        contract: RPC_CONTRACT_VERSION,
        code: "TENANT_ACCESS_DENIED",
        message: `Cross-tenant read denied for tenant "${targetTenantId}"`,
      };
    }

    if (deliveryId !== undefined) {
      const record = this.store.getById(deliveryId);
      if (record && record.tenantId !== auth.tenantId) {
        return {
          ok: false,
          statusCode: 403,
          featureId: FEATURE_ID,
          contract: RPC_CONTRACT_VERSION,
          code: "TENANT_ACCESS_DENIED",
          message: `Delivery record "${deliveryId}" belongs to another tenant`,
        };
      }
      const matched = record ? [record] : [];
      return {
        ok: true,
        statusCode: 200,
        featureId: FEATURE_ID,
        contract: RPC_CONTRACT_VERSION,
        entity: ENTITY_NAME,
        tenantId: auth.tenantId,
        total: matched.length,
        queuedCount: matched.filter((item) => item.queuedForRelay).length,
        records: matched,
      };
    }

    const records = this.store.listByTenant(auth.tenantId);
    return {
      ok: true,
      statusCode: 200,
      featureId: FEATURE_ID,
      contract: RPC_CONTRACT_VERSION,
      entity: ENTITY_NAME,
      tenantId: auth.tenantId,
      total: records.length,
      queuedCount: this.store.listQueuedForRelay(auth.tenantId).length,
      records,
    };
  }

  async execute(
    rawPayload: unknown,
    auth: AuthContext
  ): Promise<AdapterActionResult> {
    const startTime = performance.now();

    if (!isNonEmptyString(auth.tenantId) || !isNonEmptyString(auth.actorId)) {
      return {
        ok: false,
        statusCode: 401,
        featureId: FEATURE_ID,
        contract: RPC_CONTRACT_VERSION,
        code: "UNAUTHORIZED",
        message: "Authenticated tenantId and actorId are required",
      };
    }

    const validation = validateOwn18Payload(rawPayload);
    if (!validation.valid || !validation.data) {
      return {
        ok: false,
        statusCode: 400,
        featureId: FEATURE_ID,
        contract: RPC_CONTRACT_VERSION,
        code: "SCHEMA_VALIDATION_FAILED",
        message: "OWN-18 (contracts.download.rpc.v1) payload validation failed",
        issues: validation.issues,
      };
    }

    const payload = validation.data;

    // [SES-1] ReBAC tenant isolation & IDOR 403 denial
    if (payload.tenantId !== auth.tenantId) {
      return {
        ok: false,
        statusCode: 403,
        featureId: FEATURE_ID,
        contract: RPC_CONTRACT_VERSION,
        code: "TENANT_ACCESS_DENIED",
        message: `Tenant isolation violation: actor in "${auth.tenantId}" cannot act on "${payload.tenantId}"`,
      };
    }

    // Idempotency replay & 409 conflict detection
    const fingerprint = computePayloadFingerprint(payload);
    const existing = this.store.getIdempotencyEntry(
      payload.tenantId,
      payload.idempotencyKey
    );
    if (existing) {
      if (existing.fingerprint !== fingerprint) {
        return {
          ok: false,
          statusCode: 409,
          featureId: FEATURE_ID,
          contract: RPC_CONTRACT_VERSION,
          code: "IDEMPOTENCY_CONFLICT",
          message: `Idempotency key "${payload.idempotencyKey}" already used with a different email payload`,
        };
      }
      return {
        ...existing.response,
        statusCode: 200,
        idempotentReplay: true,
      };
    }

    // MTA-STS policy check
    const mtaSts = validateMtaStsPolicy(
      payload.fromDomain,
      payload.mtaStsMode,
      payload.mtaStsMaxAgeSeconds
    );
    if (!mtaSts.valid) {
      return {
        ok: false,
        statusCode: 400,
        featureId: FEATURE_ID,
        contract: RPC_CONTRACT_VERSION,
        code: "MTA_STS_POLICY_VIOLATION",
        message: mtaSts.reason ?? "MTA-STS policy validation failed",
      };
    }

    if (payload.operation === "inbound_reply") {
      return this.handleInboundReply(payload, mtaSts, fingerprint, startTime);
    }

    return this.handleOutboundDispatch(payload, mtaSts, fingerprint, startTime);
  }

  private async handleOutboundDispatch(
    payload: BrandedEmailRpcPayload,
    mtaSts: MtaStsValidationResult,
    fingerprint: string,
    startTime: number
  ): Promise<AdapterSuccessResponse> {
    const deliveryId = randomUUID();
    const replyDomain = payload.replyDomain ?? `reply.${payload.fromDomain}`;
    const mintedReply = this.mintTenantReplyAddress(
      payload.tenantId,
      payload.threadId,
      replyDomain
    );
    const fromAddress = payload.fromAddress ?? `no-reply@${payload.fromDomain}`;
    const selector = payload.dkimSelector ?? this.defaultDkimSelector;

    const dkim = signDkimEnvelope({
      fromDomain: payload.fromDomain,
      selector,
      from: fromAddress,
      to: payload.to,
      subject: payload.subject,
      replyTo: mintedReply.replyToAddress,
      threadId: payload.threadId,
      tenantId: payload.tenantId,
      htmlBody: payload.htmlBody,
      textBody: payload.textBody,
      timestampSec: Math.floor(this.now() / 1000),
      privateKeyPem: this.dkimPrivateKeyPem,
      hmacSecret: this.dkimHmacSecret,
    });

    const draftRecord: CommsDeliveryLogRecord = {
      entity: ENTITY_NAME,
      deliveryId,
      contract: RPC_CONTRACT_VERSION,
      operation: "outbound_dispatch",
      tenantId: payload.tenantId,
      actorId: payload.actorId,
      threadId: payload.threadId,
      fromDomain: payload.fromDomain,
      fromAddress,
      to: payload.to,
      replyToAddress: mintedReply.replyToAddress,
      subject: payload.subject,
      mtaStsMode: payload.mtaStsMode,
      mtaStsPolicyId: mtaSts.policyId,
      dkim,
      status: "dispatched",
      degraded: false,
      queuedForRelay: false,
      idempotencyKey: payload.idempotencyKey,
      enqueueLatencyMs: 0,
      createdAt: new Date(this.now()).toISOString(),
    };

    // [SES-2] Degraded fallback when upstream R25 SMTP/edge relay is unavailable
    let degraded = false;
    let queuedForRelay = false;
    let fallbackReason: string | undefined;

    try {
      const transportResult = await this.relayTransport(draftRecord);
      if (!transportResult.ok) {
        degraded = true;
        queuedForRelay = true;
        fallbackReason =
          transportResult.reason ?? "Upstream R25 SMTP/edge relay unavailable";
      }
    } catch (error) {
      degraded = true;
      queuedForRelay = true;
      fallbackReason =
        error instanceof Error
          ? error.message
          : "Upstream R25 SMTP/edge relay threw an error";
    }

    const enqueueLatencyMs = Number((performance.now() - startTime).toFixed(3));
    const finalRecord: CommsDeliveryLogRecord = {
      ...draftRecord,
      status: degraded ? "queued_degraded" : "dispatched",
      degraded,
      queuedForRelay,
      fallbackReason,
      enqueueLatencyMs,
    };

    this.store.append(finalRecord);
    const event = this.emitCloudEvent(finalRecord);

    const response: AdapterSuccessResponse = {
      ok: true,
      statusCode: degraded ? 202 : 201,
      featureId: FEATURE_ID,
      contract: RPC_CONTRACT_VERSION,
      entity: ENTITY_NAME,
      idempotentReplay: false,
      degraded,
      queuedForRelay,
      enqueueLatencyMs,
      record: finalRecord,
      event,
    };

    this.store.setIdempotencyEntry(payload.tenantId, payload.idempotencyKey, {
      fingerprint,
      response,
    });

    return response;
  }

  private handleInboundReply(
    payload: BrandedEmailRpcPayload,
    mtaSts: MtaStsValidationResult,
    fingerprint: string,
    startTime: number
  ): AdapterActionResult {
    const verified = this.verifyReplyAddress(payload.to);
    if (!verified.valid || !verified.tenantId || !verified.threadId) {
      return {
        ok: false,
        statusCode: 403,
        featureId: FEATURE_ID,
        contract: RPC_CONTRACT_VERSION,
        code: "INVALID_REPLY_TOKEN",
        message: verified.reason ?? "Inbound reply token verification failed",
      };
    }

    // [SES-1] Strict tenant binding check between verified reply token and authenticated tenant
    if (verified.tenantId !== payload.tenantId) {
      return {
        ok: false,
        statusCode: 403,
        featureId: FEATURE_ID,
        contract: RPC_CONTRACT_VERSION,
        code: "TENANT_ACCESS_DENIED",
        message: `Reply token tenant "${verified.tenantId}" does not match authenticated tenant "${payload.tenantId}"`,
      };
    }

    // Verify thread consistency if caller specified a threadId
    if (payload.threadId !== verified.threadId) {
      return {
        ok: false,
        statusCode: 403,
        featureId: FEATURE_ID,
        contract: RPC_CONTRACT_VERSION,
        code: "INVALID_REPLY_TOKEN",
        message: `Reply token thread "${verified.threadId}" does not match payload thread "${payload.threadId}"`,
      };
    }

    const deliveryId = randomUUID();
    const enqueueLatencyMs = Number((performance.now() - startTime).toFixed(3));
    const fromAddress = payload.fromAddress ?? `customer@${payload.fromDomain}`;

    const record: CommsDeliveryLogRecord = {
      entity: ENTITY_NAME,
      deliveryId,
      contract: RPC_CONTRACT_VERSION,
      operation: "inbound_reply",
      tenantId: verified.tenantId,
      actorId: payload.actorId,
      threadId: verified.threadId,
      fromDomain: payload.fromDomain,
      fromAddress,
      to: payload.to,
      replyToAddress: payload.to,
      subject: payload.subject,
      mtaStsMode: payload.mtaStsMode,
      mtaStsPolicyId: mtaSts.policyId,
      status: "inbound_ingested",
      degraded: false,
      queuedForRelay: false,
      idempotencyKey: payload.idempotencyKey,
      enqueueLatencyMs,
      createdAt: new Date(this.now()).toISOString(),
    };

    this.store.append(record);
    const event = this.emitCloudEvent(record);

    const response: AdapterSuccessResponse = {
      ok: true,
      statusCode: 201,
      featureId: FEATURE_ID,
      contract: RPC_CONTRACT_VERSION,
      entity: ENTITY_NAME,
      idempotentReplay: false,
      degraded: false,
      queuedForRelay: false,
      enqueueLatencyMs,
      record,
      event,
    };

    this.store.setIdempotencyEntry(payload.tenantId, payload.idempotencyKey, {
      fingerprint,
      response,
    });

    return response;
  }

  private emitCloudEvent(record: CommsDeliveryLogRecord): CloudEventEnvelope {
    const event: CloudEventEnvelope = {
      specversion: "1.0",
      id: randomUUID(),
      source: ROUTE_PATH,
      type: CLOUD_EVENT_TYPE,
      time: new Date(this.now()).toISOString(),
      datacontenttype: "application/json",
      subject: `${record.tenantId}/${record.threadId}/${record.deliveryId}`,
      data: {
        entity: ENTITY_NAME,
        featureId: FEATURE_ID,
        ownership: OWNERSHIP_CONTRACT,
        operation: record.operation,
        deliveryId: record.deliveryId,
        tenantId: record.tenantId,
        actorId: record.actorId,
        threadId: record.threadId,
        fromDomain: record.fromDomain,
        status: record.status,
        degraded: record.degraded,
        queuedForRelay: record.queuedForRelay,
        dkimSigned: record.dkim !== undefined,
        mtaStsMode: record.mtaStsMode,
        enqueueLatencyMs: record.enqueueLatencyMs,
      },
    };

    this.emittedEvents.push(event);
    if (this.eventEmitter) {
      this.eventEmitter(event);
    }
    return event;
  }
}

export const defaultBrandedEmailAdapter = new BrandedEmailEdgeAdapter();

const parseAuthContext = (request: Request): AuthContext => {
  const tenantId = request.headers.get("x-tenant-id")?.trim() ?? "";
  const actorId = request.headers.get("x-actor-id")?.trim() ?? "";
  const rolesHeader = request.headers.get("x-actor-roles")?.trim() ?? "";
  const roles =
    rolesHeader.length > 0
      ? rolesHeader
          .split(",")
          .map((role) => role.trim())
          .filter((role) => role.length > 0)
      : ["member"];
  return { tenantId, actorId, roles };
};

const jsonResponse = (body: unknown, status: number): Response => {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "x-feature-id": FEATURE_ID,
      "x-rpc-contract": RPC_CONTRACT_VERSION,
    },
  });
};

export const handleBrandedEmailLoader = async (
  request: Request,
  adapter: BrandedEmailEdgeAdapter = defaultBrandedEmailAdapter
): Promise<Response> => {
  if (request.method.toUpperCase() !== "GET") {
    return jsonResponse(
      {
        ok: false,
        statusCode: 405,
        featureId: FEATURE_ID,
        contract: RPC_CONTRACT_VERSION,
        code: "METHOD_NOT_ALLOWED",
        message: "Only GET is supported on loader",
      },
      405
    );
  }

  const auth = parseAuthContext(request);
  const url = new URL(request.url);
  const requestedTenantId = url.searchParams.get("tenantId") ?? undefined;
  const deliveryId = url.searchParams.get("deliveryId") ?? undefined;

  const result = adapter.queryDeliveryLogs(auth, requestedTenantId, deliveryId);
  return jsonResponse(result, result.statusCode);
};

export const handleBrandedEmailAction = async (
  request: Request,
  adapter: BrandedEmailEdgeAdapter = defaultBrandedEmailAdapter
): Promise<Response> => {
  if (request.method.toUpperCase() !== "POST") {
    return jsonResponse(
      {
        ok: false,
        statusCode: 405,
        featureId: FEATURE_ID,
        contract: RPC_CONTRACT_VERSION,
        code: "METHOD_NOT_ALLOWED",
        message: "Only POST is supported on action",
      },
      405
    );
  }

  const auth = parseAuthContext(request);
  let rawBody: unknown;
  try {
    rawBody = await request.json();
  } catch {
    return jsonResponse(
      {
        ok: false,
        statusCode: 400,
        featureId: FEATURE_ID,
        contract: RPC_CONTRACT_VERSION,
        code: "SCHEMA_VALIDATION_FAILED",
        message: "Request body must be valid JSON",
      },
      400
    );
  }

  if (isRecord(rawBody) && rawBody["idempotencyKey"] === undefined) {
    const headerKey = request.headers.get("idempotency-key")?.trim();
    if (headerKey) {
      rawBody = { ...rawBody, idempotencyKey: headerKey };
    }
  }

  const result = await adapter.execute(rawBody, auth);
  return jsonResponse(result, result.statusCode);
};
