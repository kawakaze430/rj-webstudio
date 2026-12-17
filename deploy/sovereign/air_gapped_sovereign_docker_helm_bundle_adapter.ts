import { createHash, randomUUID } from "node:crypto";
import { performance } from "node:perf_hooks";

export const FEATURE_ID = "R05-F31" as const;
export const SCHEMA_VERSION = "internal.core.v1" as const;
export const ROUTE_PATH =
  "/api/v2/rj_webstudio/air-gapped-sovereign-docker-helm-bundle" as const;
export const ENTITY_NAME = "rj_webstudio_deployment_release_meta_f31" as const;
export const EVENT_TYPE =
  "com.atelier.r05.air_gapped_sovereign_docker_helm_bundle.v1" as const;
export const COLD_BOOT_SLA_BUDGET_SECONDS = 90 as const;

export type SovereignPermission =
  | "deployment:sovereign:read"
  | "deployment:sovereign:write";

export type SovereignImageSpec = {
  readonly name: string;
  readonly reference: string;
  readonly estimatedBootSeconds?: number;
  readonly sizeMb?: number;
};

export type GitOpsResourceState = {
  readonly kind: string;
  readonly namespace: string;
  readonly name: string;
  readonly imageRef?: string;
  readonly replicas?: number;
  readonly specHash: string;
};

export type SovereignBundleRequest = {
  readonly schemaVersion: typeof SCHEMA_VERSION;
  readonly tenantId: string;
  readonly actorId: string;
  readonly releaseVersion: string;
  readonly airGappedRegistry: string;
  readonly airGapped: boolean;
  readonly allowExternalEgress: boolean;
  readonly images: readonly SovereignImageSpec[];
  readonly helmValues: Readonly<Record<string, unknown>>;
  readonly idempotencyKey: string;
  readonly desiredGitOpsState?: readonly GitOpsResourceState[];
  readonly liveGitOpsState?: readonly GitOpsResourceState[];
  readonly gitOpsControllerReachable?: boolean;
  readonly ociMirrorReachable?: boolean;
};

export type SchemaValidationError = {
  readonly field: string;
  readonly code: string;
  readonly message: string;
};

export type SchemaValidationResult =
  | {
      readonly ok: true;
      readonly value: SovereignBundleRequest;
    }
  | {
      readonly ok: false;
      readonly errors: readonly SchemaValidationError[];
    };

export type AirGapViolation = {
  readonly code:
    | "AIRGAP_EXTERNAL_EGRESS_FORBIDDEN"
    | "AIRGAP_PUBLIC_REGISTRY_FORBIDDEN"
    | "AIRGAP_FLOATING_TAG_FORBIDDEN"
    | "AIRGAP_DIGEST_PIN_REQUIRED"
    | "AIRGAP_REGISTRY_MISMATCH"
    | "AIRGAP_PUBLIC_EGRESS_URL_DETECTED";
  readonly path: string;
  readonly message: string;
};

export type PinnedImageDigest = {
  readonly name: string;
  readonly repository: string;
  readonly digest: string;
  readonly reference: string;
  readonly sizeMb: number;
  readonly estimatedBootSeconds: number;
};

export type AirGapValidationResult = {
  readonly valid: boolean;
  readonly violations: readonly AirGapViolation[];
  readonly pinnedImages: readonly PinnedImageDigest[];
  readonly renderedHelmValuesYaml: string;
  readonly sbomDigestSha256: string;
};

export type GitOpsDriftItem = {
  readonly resourceKey: string;
  readonly action: "create" | "update" | "prune";
  readonly reason: string;
  readonly liveSpecHash: string | null;
  readonly desiredSpecHash: string | null;
};

export type ColdBootPhaseEstimate = {
  readonly phase:
    | "oci-mirror-preload"
    | "helm-template-apply"
    | "workload-readiness-probe"
    | "gitops-drift-convergence";
  readonly estimatedSeconds: number;
};

export type ColdBootReadinessPlan = {
  readonly slaBudgetSeconds: number;
  readonly totalEstimatedSeconds: number;
  readonly withinSlaBudget: boolean;
  readonly phases: readonly ColdBootPhaseEstimate[];
};

export type GitOpsReconciliationResult = {
  readonly inSyncCount: number;
  readonly driftDetected: boolean;
  readonly diffs: readonly GitOpsDriftItem[];
  readonly coldBootPlan: ColdBootReadinessPlan;
};

export type OfflineTarballArtifact = {
  readonly path: string;
  readonly sha256: string;
  readonly kind:
    | "oci-image-tar"
    | "helm-values"
    | "sbom"
    | "verification-script";
};

export type OfflineTarballFallback = {
  readonly archiveName: string;
  readonly archiveSha256: string;
  readonly artifacts: readonly OfflineTarballArtifact[];
  readonly verificationScript: string;
};

export type SovereignCloudEvent = {
  readonly specversion: "1.0";
  readonly id: string;
  readonly source: typeof ROUTE_PATH;
  readonly type: typeof EVENT_TYPE;
  readonly subject: string;
  readonly time: string;
  readonly datacontenttype: "application/json";
  readonly tenantid: string;
  readonly data: {
    readonly entity: typeof ENTITY_NAME;
    readonly featureId: typeof FEATURE_ID;
    readonly schemaVersion: typeof SCHEMA_VERSION;
    readonly releaseId: string;
    readonly tenantId: string;
    readonly actorId: string;
    readonly releaseVersion: string;
    readonly airGappedRegistry: string;
    readonly imageCount: number;
    readonly sbomDigestSha256: string;
    readonly driftDetected: boolean;
    readonly coldBootEstimatedSeconds: number;
    readonly degraded: boolean;
    readonly fallbackReason: string | null;
  };
};

export type SovereignReleaseMetaRecord = {
  readonly entity: typeof ENTITY_NAME;
  readonly featureId: typeof FEATURE_ID;
  readonly schemaVersion: typeof SCHEMA_VERSION;
  readonly releaseId: string;
  readonly tenantId: string;
  readonly actorId: string;
  readonly releaseVersion: string;
  readonly airGappedRegistry: string;
  readonly airGapped: boolean;
  readonly allowExternalEgress: boolean;
  readonly idempotencyKey: string;
  readonly requestFingerprint: string;
  readonly pinnedImages: readonly PinnedImageDigest[];
  readonly sbomDigestSha256: string;
  readonly renderedHelmValuesYaml: string;
  readonly gitOpsReconciliation: GitOpsReconciliationResult;
  readonly degraded: boolean;
  readonly fallbackReason: string | null;
  readonly offlineBundle: OfflineTarballFallback | null;
  readonly eventId: string;
  readonly manifestGenerationMs: number;
  readonly createdAt: string;
};

export type AuthContext = {
  readonly tenantId: string;
  readonly actorId: string;
  readonly permissions: readonly SovereignPermission[];
};

export type InfrastructureHealthProbe = () => {
  readonly gitOpsControllerReachable: boolean;
  readonly ociMirrorReachable: boolean;
};

export type SovereignAdapterOptions = {
  readonly healthProbe?: InfrastructureHealthProbe;
  readonly onEvent?: (event: SovereignCloudEvent) => void;
  readonly now?: () => Date;
};

export type AssembleBundleResponse =
  | {
      readonly ok: true;
      readonly status: 200 | 201 | 202;
      readonly idempotentReplay: boolean;
      readonly record: SovereignReleaseMetaRecord;
      readonly event: SovereignCloudEvent | null;
    }
  | {
      readonly ok: false;
      readonly status: 400 | 401 | 403 | 409 | 422;
      readonly errorCode: string;
      readonly message: string;
      readonly details?: unknown;
    };

export type GetReleaseResponse =
  | {
      readonly ok: true;
      readonly status: 200;
      readonly entity: typeof ENTITY_NAME;
      readonly schemaVersion: typeof SCHEMA_VERSION;
      readonly tenantId: string;
      readonly release?: SovereignReleaseMetaRecord;
      readonly releases?: readonly SovereignReleaseMetaRecord[];
    }
  | {
      readonly ok: false;
      readonly status: 401 | 403 | 404;
      readonly errorCode: string;
      readonly message: string;
    };

export type RemixLoaderArgs = {
  readonly request: Request;
};

export type RemixActionArgs = {
  readonly request: Request;
};

const TENANT_ID_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9._:-]{1,127}$/;
const ACTOR_ID_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9._:@-]{1,127}$/;
const SEMVER_PATTERN =
  /^v?\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;
const REGISTRY_PATTERN =
  /^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?(?::\d{2,5})?(?:\/[a-z0-9._-]+)*$/;
const IDEMPOTENCY_KEY_PATTERN = /^[a-zA-Z0-9._:-]{4,128}$/;
const DIGEST_PIN_PATTERN =
  /^([a-z0-9.-]+(?::\d{2,5})?\/[a-z0-9._/-]+)@(sha256:[a-f0-9]{64})$/;
const FLOATING_TAG_PATTERN =
  /:(latest|main|master|edge|nightly|dev|canary|stable)(?:$|@)/i;
const URL_PATTERN = /\b(?:https?|oci):\/\/[^\s"'<>]+/gi;

const PUBLIC_REGISTRIES: ReadonlySet<string> = new Set([
  "docker.io",
  "index.docker.io",
  "registry-1.docker.io",
  "ghcr.io",
  "gcr.io",
  "quay.io",
  "public.ecr.aws",
  "mcr.microsoft.com",
  "registry.k8s.io",
  "k8s.gcr.io",
]);

const isPlainRecord = (value: unknown): value is Record<string, unknown> => {
  return (
    typeof value === "object" &&
    value !== null &&
    !Array.isArray(value) &&
    Object.prototype.toString.call(value) === "[object Object]"
  );
};

const sha256Hex = (input: string): string => {
  return createHash("sha256").update(input, "utf8").digest("hex");
};

const canonicalizeJson = (value: unknown): string => {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalizeJson(item)).join(",")}]`;
  }
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record).sort();
  const entries = keys.map((key) => {
    return `${JSON.stringify(key)}:${canonicalizeJson(record[key])}`;
  });
  return `{${entries.join(",")}}`;
};

const escapeYamlScalar = (value: unknown): string => {
  if (value === null || value === undefined) {
    return "null";
  }
  if (typeof value === "boolean" || typeof value === "number") {
    return String(value);
  }
  if (typeof value === "string") {
    return JSON.stringify(value);
  }
  return JSON.stringify(value);
};

const renderYamlLines = (
  value: unknown,
  indentLevel: number,
  lines: string[]
): void => {
  const indent = "  ".repeat(indentLevel);
  if (Array.isArray(value)) {
    if (value.length === 0) {
      lines.push(`${indent}[]`);
      return;
    }
    for (const item of value) {
      if (isPlainRecord(item) || Array.isArray(item)) {
        lines.push(`${indent}-`);
        renderYamlLines(item, indentLevel + 1, lines);
      } else {
        lines.push(`${indent}- ${escapeYamlScalar(item)}`);
      }
    }
    return;
  }
  if (isPlainRecord(value)) {
    const keys = Object.keys(value).sort();
    for (const key of keys) {
      const entry = value[key];
      if (isPlainRecord(entry) || Array.isArray(entry)) {
        lines.push(`${indent}${key}:`);
        renderYamlLines(entry, indentLevel + 1, lines);
      } else {
        lines.push(`${indent}${key}: ${escapeYamlScalar(entry)}`);
      }
    }
    return;
  }
  lines.push(`${indent}${escapeYamlScalar(value)}`);
};

export const renderHelmValuesYaml = (
  helmValues: Readonly<Record<string, unknown>>,
  pinnedImages: readonly PinnedImageDigest[],
  airGappedRegistry: string
): string => {
  const merged: Record<string, unknown> = {
    ...helmValues,
    global: {
      ...(isPlainRecord(helmValues.global) ? helmValues.global : {}),
      airGapped: true,
      imageRegistry: airGappedRegistry,
      pullPolicy: "IfNotPresent",
    },
    pinnedImages: pinnedImages.map((img) => ({
      name: img.name,
      repository: img.repository,
      digest: img.digest,
    })),
  };
  const lines: string[] = [`# Generated by ${FEATURE_ID} (${SCHEMA_VERSION})`];
  renderYamlLines(merged, 0, lines);
  return `${lines.join("\n")}\n`;
};

const isInternalHost = (
  hostWithPort: string,
  airGappedRegistry: string
): boolean => {
  const host = hostWithPort.toLowerCase().split(":")[0] ?? "";
  const registryHost =
    (airGappedRegistry.toLowerCase().split("/")[0] ?? "").split(":")[0] ?? "";
  if (host === registryHost) {
    return true;
  }
  if (
    host === "localhost" ||
    host === "127.0.0.1" ||
    host.endsWith(".local") ||
    host.endsWith(".internal") ||
    host.endsWith(".cluster.local") ||
    host.endsWith(".svc") ||
    host.endsWith(".lan")
  ) {
    return true;
  }
  if (
    host.startsWith("10.") ||
    host.startsWith("192.168.") ||
    /^172\.(?:1[6-9]|2\d|3[0-1])\./.test(host)
  ) {
    return true;
  }
  return false;
};

const scanHelmValuesForExternalUrls = (
  value: unknown,
  currentPath: string,
  airGappedRegistry: string,
  violations: AirGapViolation[]
): void => {
  if (typeof value === "string") {
    const matches = value.match(URL_PATTERN);
    if (matches !== null) {
      for (const matchedUrl of matches) {
        try {
          const parsed = new URL(matchedUrl);
          if (!isInternalHost(parsed.host, airGappedRegistry)) {
            violations.push({
              code: "AIRGAP_PUBLIC_EGRESS_URL_DETECTED",
              path: currentPath,
              message: `Public internet egress URL "${matchedUrl}" is forbidden in air-gapped mode.`,
            });
          }
        } catch {
          violations.push({
            code: "AIRGAP_PUBLIC_EGRESS_URL_DETECTED",
            path: currentPath,
            message: `Unparseable external URL "${matchedUrl}" is forbidden in air-gapped mode.`,
          });
        }
      }
    }
    return;
  }
  if (Array.isArray(value)) {
    for (let index = 0; index < value.length; index += 1) {
      scanHelmValuesForExternalUrls(
        value[index],
        `${currentPath}[${String(index)}]`,
        airGappedRegistry,
        violations
      );
    }
    return;
  }
  if (isPlainRecord(value)) {
    for (const key of Object.keys(value)) {
      scanHelmValuesForExternalUrls(
        value[key],
        `${currentPath}.${key}`,
        airGappedRegistry,
        violations
      );
    }
  }
};

export const validateCoreUniqueBundleRequest = (
  payload: unknown
): SchemaValidationResult => {
  const errors: SchemaValidationError[] = [];
  if (!isPlainRecord(payload)) {
    return {
      ok: false,
      errors: [
        {
          field: "$",
          code: "INVALID_OBJECT",
          message: "Request payload must be a JSON object.",
        },
      ],
    };
  }

  if (payload.schemaVersion !== SCHEMA_VERSION) {
    errors.push({
      field: "schemaVersion",
      code: "INVALID_SCHEMA_VERSION",
      message: `schemaVersion must equal "${SCHEMA_VERSION}".`,
    });
  }

  const tenantId =
    typeof payload.tenantId === "string" ? payload.tenantId.trim() : "";
  if (!TENANT_ID_PATTERN.test(tenantId)) {
    errors.push({
      field: "tenantId",
      code: "INVALID_TENANT_ID",
      message: "tenantId must be a non-empty alphanumeric identifier.",
    });
  }

  const actorId =
    typeof payload.actorId === "string" ? payload.actorId.trim() : "";
  if (!ACTOR_ID_PATTERN.test(actorId)) {
    errors.push({
      field: "actorId",
      code: "INVALID_ACTOR_ID",
      message: "actorId must be a non-empty actor identifier.",
    });
  }

  const releaseVersion =
    typeof payload.releaseVersion === "string"
      ? payload.releaseVersion.trim()
      : "";
  if (!SEMVER_PATTERN.test(releaseVersion)) {
    errors.push({
      field: "releaseVersion",
      code: "INVALID_RELEASE_VERSION",
      message: "releaseVersion must be a valid SemVer string (e.g. 1.2.0).",
    });
  }

  const airGappedRegistry =
    typeof payload.airGappedRegistry === "string"
      ? payload.airGappedRegistry.trim()
      : "";
  if (!REGISTRY_PATTERN.test(airGappedRegistry)) {
    errors.push({
      field: "airGappedRegistry",
      code: "INVALID_REGISTRY",
      message:
        "airGappedRegistry must be a valid registry hostname without protocol prefix.",
    });
  }

  const airGapped = payload.airGapped === undefined ? true : payload.airGapped;
  if (typeof airGapped !== "boolean") {
    errors.push({
      field: "airGapped",
      code: "INVALID_BOOLEAN",
      message: "airGapped must be a boolean.",
    });
  }

  if (typeof payload.allowExternalEgress !== "boolean") {
    errors.push({
      field: "allowExternalEgress",
      code: "INVALID_BOOLEAN",
      message: "allowExternalEgress must be a boolean.",
    });
  }

  const idempotencyKey =
    typeof payload.idempotencyKey === "string"
      ? payload.idempotencyKey.trim()
      : "";
  if (!IDEMPOTENCY_KEY_PATTERN.test(idempotencyKey)) {
    errors.push({
      field: "idempotencyKey",
      code: "INVALID_IDEMPOTENCY_KEY",
      message: "idempotencyKey must be 4-128 safe identifier characters.",
    });
  }

  if (!isPlainRecord(payload.helmValues)) {
    errors.push({
      field: "helmValues",
      code: "INVALID_HELM_VALUES",
      message: "helmValues must be a plain JSON object.",
    });
  }

  const validatedImages: SovereignImageSpec[] = [];
  if (!Array.isArray(payload.images) || payload.images.length === 0) {
    errors.push({
      field: "images",
      code: "IMAGES_REQUIRED",
      message: "images must be a non-empty array of OCI image specifications.",
    });
  } else {
    for (let index = 0; index < payload.images.length; index += 1) {
      const rawImage = payload.images[index];
      if (!isPlainRecord(rawImage)) {
        errors.push({
          field: `images[${String(index)}]`,
          code: "INVALID_IMAGE_SPEC",
          message: "Each image entry must be an object.",
        });
        continue;
      }
      const name =
        typeof rawImage.name === "string" ? rawImage.name.trim() : "";
      const reference =
        typeof rawImage.reference === "string" ? rawImage.reference.trim() : "";
      if (name.length === 0) {
        errors.push({
          field: `images[${String(index)}].name`,
          code: "INVALID_IMAGE_NAME",
          message: "Image name must be a non-empty string.",
        });
      }
      if (reference.length === 0) {
        errors.push({
          field: `images[${String(index)}].reference`,
          code: "INVALID_IMAGE_REFERENCE",
          message: "Image reference must be a non-empty string.",
        });
      }
      let estimatedBootSeconds: number | undefined;
      if (rawImage.estimatedBootSeconds !== undefined) {
        if (
          typeof rawImage.estimatedBootSeconds !== "number" ||
          !Number.isFinite(rawImage.estimatedBootSeconds) ||
          rawImage.estimatedBootSeconds < 0
        ) {
          errors.push({
            field: `images[${String(index)}].estimatedBootSeconds`,
            code: "INVALID_BOOT_SECONDS",
            message:
              "estimatedBootSeconds must be a non-negative finite number.",
          });
        } else {
          estimatedBootSeconds = rawImage.estimatedBootSeconds;
        }
      }
      let sizeMb: number | undefined;
      if (rawImage.sizeMb !== undefined) {
        if (
          typeof rawImage.sizeMb !== "number" ||
          !Number.isFinite(rawImage.sizeMb) ||
          rawImage.sizeMb <= 0
        ) {
          errors.push({
            field: `images[${String(index)}].sizeMb`,
            code: "INVALID_SIZE_MB",
            message: "sizeMb must be a positive finite number.",
          });
        } else {
          sizeMb = rawImage.sizeMb;
        }
      }
      validatedImages.push({
        name,
        reference,
        estimatedBootSeconds,
        sizeMb,
      });
    }
  }

  const validateGitOpsList = (
    rawList: unknown,
    fieldName: string
  ): readonly GitOpsResourceState[] | undefined => {
    if (rawList === undefined) {
      return undefined;
    }
    if (!Array.isArray(rawList)) {
      errors.push({
        field: fieldName,
        code: "INVALID_GITOPS_STATE",
        message: `${fieldName} must be an array of GitOps resource states.`,
      });
      return undefined;
    }
    const items: GitOpsResourceState[] = [];
    for (let index = 0; index < rawList.length; index += 1) {
      const entry = rawList[index];
      if (!isPlainRecord(entry)) {
        errors.push({
          field: `${fieldName}[${String(index)}]`,
          code: "INVALID_GITOPS_RESOURCE",
          message: "GitOps resource entry must be an object.",
        });
        continue;
      }
      const kind = typeof entry.kind === "string" ? entry.kind.trim() : "";
      const namespace =
        typeof entry.namespace === "string" ? entry.namespace.trim() : "";
      const name = typeof entry.name === "string" ? entry.name.trim() : "";
      const specHash =
        typeof entry.specHash === "string" ? entry.specHash.trim() : "";
      if (
        kind.length === 0 ||
        namespace.length === 0 ||
        name.length === 0 ||
        specHash.length === 0
      ) {
        errors.push({
          field: `${fieldName}[${String(index)}]`,
          code: "INVALID_GITOPS_RESOURCE",
          message: "kind, namespace, name, and specHash are required strings.",
        });
        continue;
      }
      items.push({
        kind,
        namespace,
        name,
        specHash,
        imageRef:
          typeof entry.imageRef === "string" ? entry.imageRef : undefined,
        replicas:
          typeof entry.replicas === "number" ? entry.replicas : undefined,
      });
    }
    return items;
  };

  const desiredGitOpsState = validateGitOpsList(
    payload.desiredGitOpsState,
    "desiredGitOpsState"
  );
  const liveGitOpsState = validateGitOpsList(
    payload.liveGitOpsState,
    "liveGitOpsState"
  );

  if (
    payload.gitOpsControllerReachable !== undefined &&
    typeof payload.gitOpsControllerReachable !== "boolean"
  ) {
    errors.push({
      field: "gitOpsControllerReachable",
      code: "INVALID_BOOLEAN",
      message: "gitOpsControllerReachable must be a boolean.",
    });
  }

  if (
    payload.ociMirrorReachable !== undefined &&
    typeof payload.ociMirrorReachable !== "boolean"
  ) {
    errors.push({
      field: "ociMirrorReachable",
      code: "INVALID_BOOLEAN",
      message: "ociMirrorReachable must be a boolean.",
    });
  }

  if (errors.length > 0) {
    return {
      ok: false,
      errors,
    };
  }

  return {
    ok: true,
    value: {
      schemaVersion: SCHEMA_VERSION,
      tenantId,
      actorId,
      releaseVersion,
      airGappedRegistry,
      airGapped: airGapped as boolean,
      allowExternalEgress: payload.allowExternalEgress as boolean,
      images: validatedImages,
      helmValues: payload.helmValues as Readonly<Record<string, unknown>>,
      idempotencyKey,
      desiredGitOpsState,
      liveGitOpsState,
      gitOpsControllerReachable:
        typeof payload.gitOpsControllerReachable === "boolean"
          ? payload.gitOpsControllerReachable
          : undefined,
      ociMirrorReachable:
        typeof payload.ociMirrorReachable === "boolean"
          ? payload.ociMirrorReachable
          : undefined,
    },
  };
};

export const validateAirGappedBundle = (
  request: SovereignBundleRequest
): AirGapValidationResult => {
  const violations: AirGapViolation[] = [];
  const pinnedImages: PinnedImageDigest[] = [];

  const registryHost =
    (request.airGappedRegistry.toLowerCase().split("/")[0] ?? "").split(
      ":"
    )[0] ?? "";

  if (request.airGapped) {
    if (request.allowExternalEgress) {
      violations.push({
        code: "AIRGAP_EXTERNAL_EGRESS_FORBIDDEN",
        path: "allowExternalEgress",
        message:
          "External internet egress must be disabled when airGapped is true.",
      });
    }
    if (PUBLIC_REGISTRIES.has(registryHost)) {
      violations.push({
        code: "AIRGAP_PUBLIC_REGISTRY_FORBIDDEN",
        path: "airGappedRegistry",
        message: `Public registry "${request.airGappedRegistry}" is forbidden in air-gapped mode.`,
      });
    }
  }

  for (let index = 0; index < request.images.length; index += 1) {
    const img = request.images[index];
    if (img === undefined) {
      continue;
    }
    const imagePath = `images[${String(index)}].reference`;
    if (FLOATING_TAG_PATTERN.test(img.reference)) {
      violations.push({
        code: "AIRGAP_FLOATING_TAG_FORBIDDEN",
        path: imagePath,
        message: `Floating tag in "${img.reference}" is forbidden; pin by @sha256:<64hex>.`,
      });
      continue;
    }

    const digestMatch = DIGEST_PIN_PATTERN.exec(img.reference);
    if (digestMatch === null) {
      violations.push({
        code: "AIRGAP_DIGEST_PIN_REQUIRED",
        path: imagePath,
        message: `Image "${img.reference}" must be pinned by @sha256:<64hex> digest.`,
      });
      continue;
    }

    const repository = digestMatch[1] ?? "";
    const digest = digestMatch[2] ?? "";
    if (
      request.airGapped &&
      !repository.startsWith(`${request.airGappedRegistry}/`)
    ) {
      violations.push({
        code: "AIRGAP_REGISTRY_MISMATCH",
        path: imagePath,
        message: `Image "${img.reference}" must reside on private registry "${request.airGappedRegistry}".`,
      });
      continue;
    }

    const sizeMb = img.sizeMb ?? 120;
    const estimatedBootSeconds =
      img.estimatedBootSeconds ?? Math.max(2, Math.round(sizeMb / 60));

    pinnedImages.push({
      name: img.name,
      repository,
      digest,
      reference: img.reference,
      sizeMb,
      estimatedBootSeconds,
    });
  }

  if (request.airGapped) {
    scanHelmValuesForExternalUrls(
      request.helmValues,
      "helmValues",
      request.airGappedRegistry,
      violations
    );
  }

  const renderedHelmValuesYaml = renderHelmValuesYaml(
    request.helmValues,
    pinnedImages,
    request.airGappedRegistry
  );

  const sbomDigestSha256 = sha256Hex(
    canonicalizeJson({
      entity: ENTITY_NAME,
      releaseVersion: request.releaseVersion,
      airGappedRegistry: request.airGappedRegistry,
      pinnedImages: pinnedImages.map((img) => ({
        name: img.name,
        reference: img.reference,
        digest: img.digest,
      })),
      helmValuesSha256: sha256Hex(renderedHelmValuesYaml),
    })
  );

  return {
    valid: violations.length === 0,
    violations,
    pinnedImages,
    renderedHelmValuesYaml,
    sbomDigestSha256,
  };
};

const buildDefaultDesiredGitOpsState = (
  request: SovereignBundleRequest,
  pinnedImages: readonly PinnedImageDigest[]
): readonly GitOpsResourceState[] => {
  const namespace =
    typeof request.helmValues.namespace === "string" &&
    request.helmValues.namespace.trim().length > 0
      ? request.helmValues.namespace.trim()
      : `sovereign-${request.tenantId}`;
  const replicas =
    typeof request.helmValues.replicaCount === "number" &&
    Number.isFinite(request.helmValues.replicaCount) &&
    request.helmValues.replicaCount >= 1
      ? Math.floor(request.helmValues.replicaCount)
      : 2;

  return pinnedImages.map((img) => ({
    kind: "Deployment",
    namespace,
    name: img.name,
    imageRef: img.reference,
    replicas,
    specHash: sha256Hex(
      canonicalizeJson({
        kind: "Deployment",
        namespace,
        name: img.name,
        imageRef: img.reference,
        replicas,
        releaseVersion: request.releaseVersion,
      })
    ),
  }));
};

export const reconcileGitOpsState = (
  desiredState: readonly GitOpsResourceState[],
  liveState: readonly GitOpsResourceState[],
  pinnedImages: readonly PinnedImageDigest[]
): GitOpsReconciliationResult => {
  const desiredMap = new Map<string, GitOpsResourceState>();
  const liveMap = new Map<string, GitOpsResourceState>();

  for (const item of desiredState) {
    desiredMap.set(`${item.kind}/${item.namespace}/${item.name}`, item);
  }
  for (const item of liveState) {
    liveMap.set(`${item.kind}/${item.namespace}/${item.name}`, item);
  }

  const diffs: GitOpsDriftItem[] = [];
  let inSyncCount = 0;

  for (const [resourceKey, desired] of desiredMap.entries()) {
    const live = liveMap.get(resourceKey);
    if (live === undefined) {
      diffs.push({
        resourceKey,
        action: "create",
        reason: "Resource missing in live cluster state.",
        liveSpecHash: null,
        desiredSpecHash: desired.specHash,
      });
      continue;
    }
    if (
      live.specHash !== desired.specHash ||
      live.imageRef !== desired.imageRef
    ) {
      diffs.push({
        resourceKey,
        action: "update",
        reason:
          live.imageRef !== desired.imageRef
            ? "Image digest drift detected between live and desired manifest."
            : "Manifest spec hash drift detected.",
        liveSpecHash: live.specHash,
        desiredSpecHash: desired.specHash,
      });
      continue;
    }
    inSyncCount += 1;
  }

  for (const [resourceKey, live] of liveMap.entries()) {
    if (!desiredMap.has(resourceKey)) {
      diffs.push({
        resourceKey,
        action: "prune",
        reason: "Orphaned resource present in live cluster state.",
        liveSpecHash: live.specHash,
        desiredSpecHash: null,
      });
    }
  }

  diffs.sort((a, b) => a.resourceKey.localeCompare(b.resourceKey));

  const ociMirrorPreloadSeconds = pinnedImages.reduce((acc, img) => {
    return acc + Math.max(1, Math.ceil(img.sizeMb / 100));
  }, 4);
  const helmTemplateApplySeconds = Math.max(
    3,
    Math.ceil(desiredState.length * 1.5)
  );
  const workloadReadinessSeconds = pinnedImages.reduce((acc, img) => {
    return acc + img.estimatedBootSeconds;
  }, 6);
  const gitOpsDriftConvergenceSeconds = Math.max(2, diffs.length * 2);

  const phases: readonly ColdBootPhaseEstimate[] = [
    { phase: "oci-mirror-preload", estimatedSeconds: ociMirrorPreloadSeconds },
    {
      phase: "helm-template-apply",
      estimatedSeconds: helmTemplateApplySeconds,
    },
    {
      phase: "workload-readiness-probe",
      estimatedSeconds: workloadReadinessSeconds,
    },
    {
      phase: "gitops-drift-convergence",
      estimatedSeconds: gitOpsDriftConvergenceSeconds,
    },
  ];

  const totalEstimatedSeconds = phases.reduce(
    (sum, item) => sum + item.estimatedSeconds,
    0
  );

  return {
    inSyncCount,
    driftDetected: diffs.length > 0,
    diffs,
    coldBootPlan: {
      slaBudgetSeconds: COLD_BOOT_SLA_BUDGET_SECONDS,
      totalEstimatedSeconds,
      withinSlaBudget: totalEstimatedSeconds < COLD_BOOT_SLA_BUDGET_SECONDS,
      phases,
    },
  };
};

const buildOfflineTarballFallback = (
  request: SovereignBundleRequest,
  validation: AirGapValidationResult
): OfflineTarballFallback => {
  const archiveName = `sovereign-bundle-${request.tenantId}-${request.releaseVersion}.tar.gz`;
  const artifacts: OfflineTarballArtifact[] = [];

  for (const img of validation.pinnedImages) {
    const tarPath = `images/${img.name}.oci.tar`;
    artifacts.push({
      path: tarPath,
      sha256: sha256Hex(`${tarPath}:${img.reference}:${img.digest}`),
      kind: "oci-image-tar",
    });
  }

  artifacts.push({
    path: "helm/values.sovereign.yaml",
    sha256: sha256Hex(validation.renderedHelmValuesYaml),
    kind: "helm-values",
  });

  artifacts.push({
    path: "sbom/manifest.sha256.json",
    sha256: validation.sbomDigestSha256,
    kind: "sbom",
  });

  const checksumLines = artifacts.map(
    (artifact) => `${artifact.sha256}  ${artifact.path}`
  );
  const verificationScript = [
    "#!/usr/bin/env sh",
    "set -eu",
    `# Offline Air-Gapped Sovereign Bundle Verification (${FEATURE_ID})`,
    `# Release: ${request.releaseVersion} | Registry: ${request.airGappedRegistry}`,
    "cat <<'EOF' | sha256sum -c -",
    ...checksumLines,
    "EOF",
    ...validation.pinnedImages.map(
      (img) => `ctr -n k8s.io images import "images/${img.name}.oci.tar"`
    ),
    `helm upgrade --install rj-webstudio ./helm/chart -f helm/values.sovereign.yaml --atomic --timeout ${String(COLD_BOOT_SLA_BUDGET_SECONDS)}s`,
    "",
  ].join("\n");

  artifacts.push({
    path: "scripts/verify-and-load.sh",
    sha256: sha256Hex(verificationScript),
    kind: "verification-script",
  });

  const archiveSha256 = sha256Hex(
    canonicalizeJson({
      archiveName,
      artifacts,
    })
  );

  return {
    archiveName,
    archiveSha256,
    artifacts,
    verificationScript,
  };
};

export type SovereignBundleAdapter = {
  readonly assembleBundle: (
    auth: AuthContext,
    payload: unknown
  ) => AssembleBundleResponse;
  readonly getRelease: (
    auth: AuthContext,
    queryTenantId: string,
    releaseId?: string
  ) => GetReleaseResponse;
  readonly getEmittedEvents: () => readonly SovereignCloudEvent[];
  readonly loader: (args: RemixLoaderArgs) => Promise<Response>;
  readonly action: (args: RemixActionArgs) => Promise<Response>;
  readonly resetForTest: () => void;
};

const parseAuthFromRequest = (request: Request): AuthContext | null => {
  const tenantId = request.headers.get("x-tenant-id")?.trim() ?? "";
  const actorId = request.headers.get("x-actor-id")?.trim() ?? "";
  if (tenantId.length === 0 || actorId.length === 0) {
    return null;
  }

  const rawPerms = request.headers.get("x-rebac-permissions");
  if (rawPerms === null || rawPerms.trim().length === 0) {
    return {
      tenantId,
      actorId,
      permissions: ["deployment:sovereign:read", "deployment:sovereign:write"],
    };
  }

  const parsed = rawPerms
    .split(",")
    .map((item) => item.trim())
    .filter(
      (item): item is SovereignPermission =>
        item === "deployment:sovereign:read" ||
        item === "deployment:sovereign:write"
    );

  return {
    tenantId,
    actorId,
    permissions: parsed,
  };
};

const jsonResponse = (body: unknown, status: number): Response => {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "x-core-schema": SCHEMA_VERSION,
      "x-feature-id": FEATURE_ID,
    },
  });
};

export const createSovereignBundleAdapter = (
  options: SovereignAdapterOptions = {}
): SovereignBundleAdapter => {
  const healthProbe: InfrastructureHealthProbe =
    options.healthProbe ??
    (() => ({
      gitOpsControllerReachable: true,
      ociMirrorReachable: true,
    }));
  const nowFn = options.now ?? (() => new Date());

  const releasesById = new Map<string, SovereignReleaseMetaRecord>();
  const releaseIdsByTenant = new Map<string, string[]>();
  const idempotencyIndex = new Map<string, string>();
  const emittedEvents: SovereignCloudEvent[] = [];

  const checkRebac = (
    auth: AuthContext,
    targetTenantId: string,
    requiredPermission: SovereignPermission
  ): boolean => {
    if (auth.tenantId !== targetTenantId) {
      return false;
    }
    return auth.permissions.includes(requiredPermission);
  };

  const assembleBundle = (
    auth: AuthContext,
    payload: unknown
  ): AssembleBundleResponse => {
    const startMs = performance.now();

    const parsed = validateCoreUniqueBundleRequest(payload);
    if (!parsed.ok) {
      return {
        ok: false,
        status: 400,
        errorCode: "SCHEMA_VALIDATION_FAILED",
        message:
          "Payload failed Core-Unique (internal.core.v1) schema validation.",
        details: parsed.errors,
      };
    }

    const request = parsed.value;
    if (!checkRebac(auth, request.tenantId, "deployment:sovereign:write")) {
      return {
        ok: false,
        status: 403,
        errorCode: "TENANT_ACCESS_DENIED",
        message: `Actor "${auth.actorId}" in tenant "${auth.tenantId}" is not authorized to assemble sovereign bundles for tenant "${request.tenantId}".`,
      };
    }

    const requestFingerprint = sha256Hex(
      canonicalizeJson({
        schemaVersion: request.schemaVersion,
        tenantId: request.tenantId,
        releaseVersion: request.releaseVersion,
        airGappedRegistry: request.airGappedRegistry,
        airGapped: request.airGapped,
        allowExternalEgress: request.allowExternalEgress,
        images: request.images,
        helmValues: request.helmValues,
        desiredGitOpsState: request.desiredGitOpsState ?? null,
        liveGitOpsState: request.liveGitOpsState ?? null,
      })
    );

    const idempotencyCompositeKey = `${request.tenantId}::${request.idempotencyKey}`;
    const existingReleaseId = idempotencyIndex.get(idempotencyCompositeKey);
    if (existingReleaseId !== undefined) {
      const existingRecord = releasesById.get(existingReleaseId);
      if (existingRecord !== undefined) {
        if (existingRecord.requestFingerprint !== requestFingerprint) {
          return {
            ok: false,
            status: 409,
            errorCode: "IDEMPOTENCY_CONFLICT",
            message: `Idempotency key "${request.idempotencyKey}" was already used with a different bundle specification.`,
          };
        }
        return {
          ok: true,
          status: 200,
          idempotentReplay: true,
          record: existingRecord,
          event: null,
        };
      }
    }

    const airGapValidation = validateAirGappedBundle(request);
    if (!airGapValidation.valid) {
      return {
        ok: false,
        status: 422,
        errorCode: "AIRGAP_COMPLIANCE_FAILED",
        message: "Bundle failed air-gapped sovereign compliance checks.",
        details: airGapValidation.violations,
      };
    }

    const desiredState =
      request.desiredGitOpsState ??
      buildDefaultDesiredGitOpsState(request, airGapValidation.pinnedImages);
    const liveState = request.liveGitOpsState ?? [];

    const gitOpsReconciliation = reconcileGitOpsState(
      desiredState,
      liveState,
      airGapValidation.pinnedImages
    );

    if (!gitOpsReconciliation.coldBootPlan.withinSlaBudget) {
      return {
        ok: false,
        status: 422,
        errorCode: "COLD_BOOT_SLA_BUDGET_EXCEEDED",
        message: `Estimated cold-boot duration (${String(gitOpsReconciliation.coldBootPlan.totalEstimatedSeconds)}s) exceeds < ${String(COLD_BOOT_SLA_BUDGET_SECONDS)}s SLA budget.`,
        details: gitOpsReconciliation.coldBootPlan,
      };
    }

    const probeHealth = healthProbe();
    const gitOpsReachable =
      request.gitOpsControllerReachable ??
      probeHealth.gitOpsControllerReachable;
    const ociMirrorReachable =
      request.ociMirrorReachable ?? probeHealth.ociMirrorReachable;

    const degradedReasons: string[] = [];
    if (!gitOpsReachable) {
      degradedReasons.push("GITOPS_CONTROLLER_UNREACHABLE");
    }
    if (!ociMirrorReachable) {
      degradedReasons.push("OCI_MIRROR_UNREACHABLE");
    }
    const degraded = degradedReasons.length > 0;
    const fallbackReason = degraded ? degradedReasons.join("+") : null;
    const offlineBundle = degraded
      ? buildOfflineTarballFallback(request, airGapValidation)
      : null;

    const releaseId = `rel_f31_${randomUUID().replace(/-/g, "").slice(0, 16)}`;
    const eventId = randomUUID();
    const createdAt = nowFn().toISOString();
    const manifestGenerationMs = Number(
      (performance.now() - startMs).toFixed(3)
    );

    const record: SovereignReleaseMetaRecord = {
      entity: ENTITY_NAME,
      featureId: FEATURE_ID,
      schemaVersion: SCHEMA_VERSION,
      releaseId,
      tenantId: request.tenantId,
      actorId: request.actorId,
      releaseVersion: request.releaseVersion,
      airGappedRegistry: request.airGappedRegistry,
      airGapped: request.airGapped,
      allowExternalEgress: request.allowExternalEgress,
      idempotencyKey: request.idempotencyKey,
      requestFingerprint,
      pinnedImages: airGapValidation.pinnedImages,
      sbomDigestSha256: airGapValidation.sbomDigestSha256,
      renderedHelmValuesYaml: airGapValidation.renderedHelmValuesYaml,
      gitOpsReconciliation,
      degraded,
      fallbackReason,
      offlineBundle,
      eventId,
      manifestGenerationMs,
      createdAt,
    };

    releasesById.set(releaseId, record);
    const tenantList = releaseIdsByTenant.get(request.tenantId) ?? [];
    tenantList.push(releaseId);
    releaseIdsByTenant.set(request.tenantId, tenantList);
    idempotencyIndex.set(idempotencyCompositeKey, releaseId);

    const cloudEvent: SovereignCloudEvent = {
      specversion: "1.0",
      id: eventId,
      source: ROUTE_PATH,
      type: EVENT_TYPE,
      subject: releaseId,
      time: createdAt,
      datacontenttype: "application/json",
      tenantid: request.tenantId,
      data: {
        entity: ENTITY_NAME,
        featureId: FEATURE_ID,
        schemaVersion: SCHEMA_VERSION,
        releaseId,
        tenantId: request.tenantId,
        actorId: request.actorId,
        releaseVersion: request.releaseVersion,
        airGappedRegistry: request.airGappedRegistry,
        imageCount: airGapValidation.pinnedImages.length,
        sbomDigestSha256: airGapValidation.sbomDigestSha256,
        driftDetected: gitOpsReconciliation.driftDetected,
        coldBootEstimatedSeconds:
          gitOpsReconciliation.coldBootPlan.totalEstimatedSeconds,
        degraded,
        fallbackReason,
      },
    };

    emittedEvents.push(cloudEvent);
    if (options.onEvent !== undefined) {
      options.onEvent(cloudEvent);
    }

    return {
      ok: true,
      status: degraded ? 202 : 201,
      idempotentReplay: false,
      record,
      event: cloudEvent,
    };
  };

  const getRelease = (
    auth: AuthContext,
    queryTenantId: string,
    releaseId?: string
  ): GetReleaseResponse => {
    if (!checkRebac(auth, queryTenantId, "deployment:sovereign:read")) {
      return {
        ok: false,
        status: 403,
        errorCode: "TENANT_ACCESS_DENIED",
        message: `Actor "${auth.actorId}" in tenant "${auth.tenantId}" cannot read releases for tenant "${queryTenantId}".`,
      };
    }

    if (releaseId !== undefined && releaseId.length > 0) {
      const record = releasesById.get(releaseId);
      if (record === undefined) {
        return {
          ok: false,
          status: 404,
          errorCode: "RELEASE_NOT_FOUND",
          message: `Release "${releaseId}" was not found.`,
        };
      }
      if (record.tenantId !== auth.tenantId) {
        return {
          ok: false,
          status: 403,
          errorCode: "TENANT_ACCESS_DENIED",
          message: `Release "${releaseId}" belongs to another tenant.`,
        };
      }
      return {
        ok: true,
        status: 200,
        entity: ENTITY_NAME,
        schemaVersion: SCHEMA_VERSION,
        tenantId: auth.tenantId,
        release: record,
      };
    }

    const ids = releaseIdsByTenant.get(auth.tenantId) ?? [];
    const releases: SovereignReleaseMetaRecord[] = [];
    for (const id of ids) {
      const item = releasesById.get(id);
      if (item !== undefined) {
        releases.push(item);
      }
    }

    return {
      ok: true,
      status: 200,
      entity: ENTITY_NAME,
      schemaVersion: SCHEMA_VERSION,
      tenantId: auth.tenantId,
      releases,
    };
  };

  const loader = async (args: RemixLoaderArgs): Promise<Response> => {
    const auth = parseAuthFromRequest(args.request);
    if (auth === null) {
      return jsonResponse(
        {
          ok: false,
          errorCode: "UNAUTHORIZED",
          message: "Missing required x-tenant-id or x-actor-id headers.",
        },
        401
      );
    }

    const url = new URL(args.request.url);
    const queryTenantId =
      url.searchParams.get("tenantId")?.trim() || auth.tenantId;
    const releaseId = url.searchParams.get("releaseId")?.trim() || undefined;
    const result = getRelease(auth, queryTenantId, releaseId);
    return jsonResponse(result, result.status);
  };

  const action = async (args: RemixActionArgs): Promise<Response> => {
    if (args.request.method.toUpperCase() !== "POST") {
      return jsonResponse(
        {
          ok: false,
          errorCode: "METHOD_NOT_ALLOWED",
          message: "Only POST is supported for sovereign bundle assembly.",
        },
        405
      );
    }

    const auth = parseAuthFromRequest(args.request);
    if (auth === null) {
      return jsonResponse(
        {
          ok: false,
          errorCode: "UNAUTHORIZED",
          message: "Missing required x-tenant-id or x-actor-id headers.",
        },
        401
      );
    }

    let payload: unknown;
    try {
      payload = await args.request.json();
    } catch {
      return jsonResponse(
        {
          ok: false,
          errorCode: "INVALID_JSON",
          message: "Request body must be valid JSON.",
        },
        400
      );
    }

    const result = assembleBundle(auth, payload);
    return jsonResponse(result, result.status);
  };

  const getEmittedEvents = (): readonly SovereignCloudEvent[] => {
    return [...emittedEvents];
  };

  const resetForTest = (): void => {
    releasesById.clear();
    releaseIdsByTenant.clear();
    idempotencyIndex.clear();
    emittedEvents.length = 0;
  };

  return {
    assembleBundle,
    getRelease,
    getEmittedEvents,
    loader,
    action,
    resetForTest,
  };
};

export const defaultSovereignBundleAdapter = createSovereignBundleAdapter();

export const loader = (args: RemixLoaderArgs): Promise<Response> => {
  return defaultSovereignBundleAdapter.loader(args);
};

export const action = (args: RemixActionArgs): Promise<Response> => {
  return defaultSovereignBundleAdapter.action(args);
};
