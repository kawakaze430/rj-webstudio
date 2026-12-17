/* oxlint-disable unicorn/filename-case */

export const DTCG_CONTRACT_ID = "contracts.design.tokens.dtcg.v1" as const;
export const AST_TAGGER_CONTRACT_ID = "contracts.ast.tagger.v1" as const;
export const W3C_EVENT_TYPE =
  "com.atelier.r05.w3c_design_token_system.v1" as const;
export const OWNER_ID = "OWN-13" as const;
export const FEATURE_ID = "R05-F01" as const;

export const DTCG_TOKEN_TYPES = [
  "color",
  "dimension",
  "fontFamily",
  "fontWeight",
  "duration",
  "cubicBezier",
  "number",
  "strokeStyle",
  "border",
  "transition",
  "shadow",
  "gradient",
  "typography",
  "string",
] as const;

export const STATE_MACHINE_STATUSES = [
  "PENDING",
  "VALIDATING",
  "COMPILING",
  "CHECKPOINTED",
  "COMPLETED",
  "DEGRADED_FALLBACK",
  "FAILED",
] as const;

export const COMPLEXITY_BOUNDS = {
  MAX_DEPTH: 16,
  MAX_NODES: 4096,
  MAX_ALIAS_HOPS: 32,
  MAX_PAYLOAD_BYTES: 1_048_576,
  MAX_TOKEN_PATH_LENGTH: 256,
} as const;

export type DtcgTokenType = (typeof DTCG_TOKEN_TYPES)[number];
export type StateMachineStatus = (typeof STATE_MACHINE_STATUSES)[number];

export type DtcgTokenNode = {
  $value: unknown;
  $type?: DtcgTokenType;
  $description?: string;
  $extensions?: Record<string, unknown>;
  $deprecated?: boolean | string;
};

export type DtcgTokenGroup = {
  $type?: DtcgTokenType;
  $description?: string;
  $extensions?: Record<string, unknown>;
  [key: string]: unknown;
};

export type AstTagRule = {
  selector: string;
  tag: string;
  tokenBindings: Record<string, string>;
  priority?: number;
};

export type CompileTokensRequest = {
  schemaVersion: "1.0.0";
  contractId?: typeof DTCG_CONTRACT_ID;
  astContractId?: typeof AST_TAGGER_CONTRACT_ID;
  tenantId: string;
  idempotencyKey: string;
  tokens: Record<string, unknown>;
  astRules?: readonly AstTagRule[];
  options?: {
    cssPrefix?: string;
    strictMode?: boolean;
    offlineFallback?: boolean;
    maxDepth?: number;
    maxNodes?: number;
  };
};

export type ValidationIssue = {
  code: string;
  path: string;
  message: string;
};

export type ValidationResult<T> =
  | { ok: true; data: T }
  | { ok: false; issues: ValidationIssue[] };

export type StateTransitionRecord = {
  from: StateMachineStatus;
  to: StateMachineStatus;
  timestamp: string;
  previousChecksum: string;
  nextChecksum: string;
  payloadDigest: string;
};

export type ResolvedToken = {
  path: string;
  cssVar: string;
  type: DtcgTokenType;
  rawValue: unknown;
  resolvedValue:
    | string
    | number
    | boolean
    | Record<string, unknown>
    | unknown[];
  aliasChain: string[];
  depth: number;
  description?: string;
  deprecated?: boolean | string;
};

export type TaggedAstNode = {
  id: string;
  selector: string;
  tag: string;
  priority: number;
  resolvedBindings: Record<
    string,
    { tokenPath: string; cssVar: string; value: unknown }
  >;
  deterministicHash: string;
};

export type CompileTokensOutput = {
  executionId: string;
  tenantId: string;
  idempotencyKey: string;
  contractId: typeof DTCG_CONTRACT_ID;
  astContractId: typeof AST_TAGGER_CONTRACT_ID;
  status: StateMachineStatus;
  deduplicated: boolean;
  fallbackUsed: boolean;
  compiledAt: string;
  tokens: ResolvedToken[];
  cssVariables: Record<string, string>;
  cssText: string;
  astTags: TaggedAstNode[];
  dagStats: {
    nodeCount: number;
    edgeCount: number;
    maxDepth: number;
    topologicalOrder: string[];
  };
  transitions: StateTransitionRecord[];
  auditChecksum: string;
};

export type PersistedStateRecord = {
  id: string;
  tenant_id: string;
  idempotency_key: string;
  status: StateMachineStatus;
  payload_json: string;
  audit_checksum: string;
  created_at: string;
  updated_at: string;
};

const PROTOTYPE_POLLUTION_KEYS: ReadonlySet<string> = new Set([
  "__proto__",
  "constructor",
  "prototype",
]);

const DTCG_TOKEN_TYPE_SET: ReadonlySet<string> = new Set(DTCG_TOKEN_TYPES);

const TENANT_ID_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/;
const IDEMPOTENCY_KEY_PATTERN = /^[a-zA-Z0-9._:-]{8,256}$/;
const CSS_PREFIX_PATTERN = /^[a-zA-Z][a-zA-Z0-9_-]{0,63}$/;
const AST_TAG_PATTERN = /^[a-zA-Z0-9._:/-]{1,128}$/;
const EXACT_ALIAS_PATTERN = /^\{[^{}]+\}$/;

const HEX_COLOR_PATTERN =
  /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/;
const FUNCTIONAL_COLOR_PATTERN =
  /^(?:rgb|rgba|hsl|hsla|hwb|lab|lch|oklab|oklch|color)\([^()]+\)$/i;
const NAMED_COLOR_KEYWORDS: ReadonlySet<string> = new Set([
  "transparent",
  "currentcolor",
  "black",
  "white",
  "red",
  "green",
  "blue",
  "yellow",
  "orange",
  "purple",
  "pink",
  "gray",
  "grey",
  "cyan",
  "magenta",
  "rebeccapurple",
]);

const DIMENSION_STRING_PATTERN =
  /^-?\d+(?:\.\d+)?(?:px|rem|em|%|vh|vw|vmin|vmax|ch|ex|cm|mm|in|pt|pc|dvh|dvw|svh|svw|lvh|lvw)$/;
const DIMENSION_UNIT_SET: ReadonlySet<string> = new Set([
  "px",
  "rem",
  "em",
  "%",
  "vh",
  "vw",
  "vmin",
  "vmax",
  "ch",
  "ex",
  "cm",
  "mm",
  "in",
  "pt",
  "pc",
  "dvh",
  "dvw",
  "svh",
  "svw",
  "lvh",
  "lvw",
]);

const DURATION_STRING_PATTERN = /^\d+(?:\.\d+)?(?:ms|s)$/;
const DURATION_UNIT_SET: ReadonlySet<string> = new Set(["ms", "s"]);

const FONT_WEIGHT_KEYWORDS: ReadonlySet<string> = new Set([
  "thin",
  "hairline",
  "extra-light",
  "ultra-light",
  "light",
  "normal",
  "regular",
  "medium",
  "semi-bold",
  "demi-bold",
  "bold",
  "extra-bold",
  "ultra-bold",
  "black",
  "heavy",
  "extra-black",
  "ultra-black",
]);

const STROKE_STYLE_KEYWORDS: ReadonlySet<string> = new Set([
  "solid",
  "dashed",
  "dotted",
  "double",
  "groove",
  "ridge",
  "outset",
  "inset",
]);

const LINE_CAP_KEYWORDS: ReadonlySet<string> = new Set([
  "round",
  "butt",
  "square",
]);

const UTF8_ENCODER = new TextEncoder();

export const isPrototypePollutionKey = (key: string): boolean => {
  return PROTOTYPE_POLLUTION_KEYS.has(key);
};

export const isDtcgTokenType = (value: unknown): value is DtcgTokenType => {
  return typeof value === "string" && DTCG_TOKEN_TYPE_SET.has(value);
};

const isPlainObject = (value: unknown): value is Record<string, unknown> => {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return false;
  }
  const proto = Object.getPrototypeOf(value) as unknown;
  return proto === Object.prototype || proto === null;
};

const isAliasString = (value: unknown): boolean => {
  return typeof value === "string" && EXACT_ALIAS_PATTERN.test(value.trim());
};

const scanObjectForPrototypePollution = (
  value: unknown,
  path: string,
  issues: ValidationIssue[],
  depth: number,
  seen: Set<object>
): void => {
  if (depth > COMPLEXITY_BOUNDS.MAX_DEPTH + 4) {
    return;
  }
  if (typeof value !== "object" || value === null) {
    return;
  }
  if (seen.has(value)) {
    issues.push({
      code: "CIRCULAR_PAYLOAD",
      path,
      message: `Circular object reference detected at "${path}".`,
    });
    return;
  }
  seen.add(value);
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i += 1) {
      scanObjectForPrototypePollution(
        value[i],
        `${path}[${String(i)}]`,
        issues,
        depth + 1,
        seen
      );
    }
    seen.delete(value);
    return;
  }
  const keys = Object.getOwnPropertyNames(value);
  for (const key of keys) {
    const childPath = path.length > 0 ? `${path}.${key}` : key;
    if (isPrototypePollutionKey(key)) {
      issues.push({
        code: "PROTOTYPE_POLLUTION_KEY",
        path: childPath,
        message: `Forbidden key "${key}" is not allowed.`,
      });
      continue;
    }
    const record = value as Record<string, unknown>;
    scanObjectForPrototypePollution(
      record[key],
      childPath,
      issues,
      depth + 1,
      seen
    );
  }
  seen.delete(value);
};

const validateShadowObject = (value: unknown): string | null => {
  if (isAliasString(value)) {
    return null;
  }
  if (!isPlainObject(value)) {
    return "Shadow token must be an object or array of shadow objects.";
  }
  const colorErr = validateDtcgValueByType("color", value.color);
  if (colorErr !== null) {
    return `Invalid shadow.color: ${colorErr}`;
  }
  const offsetXErr = validateDtcgValueByType("dimension", value.offsetX);
  if (offsetXErr !== null) {
    return `Invalid shadow.offsetX: ${offsetXErr}`;
  }
  const offsetYErr = validateDtcgValueByType("dimension", value.offsetY);
  if (offsetYErr !== null) {
    return `Invalid shadow.offsetY: ${offsetYErr}`;
  }
  const blurErr = validateDtcgValueByType("dimension", value.blur);
  if (blurErr !== null) {
    return `Invalid shadow.blur: ${blurErr}`;
  }
  if (value.spread !== undefined) {
    const spreadErr = validateDtcgValueByType("dimension", value.spread);
    if (spreadErr !== null) {
      return `Invalid shadow.spread: ${spreadErr}`;
    }
  }
  if (value.inset !== undefined && typeof value.inset !== "boolean") {
    return "Invalid shadow.inset: must be a boolean.";
  }
  return null;
};

export const validateDtcgValueByType = (
  type: DtcgTokenType,
  value: unknown
): string | null => {
  if (isAliasString(value)) {
    return null;
  }

  switch (type) {
    case "color": {
      if (typeof value === "string") {
        const trimmed = value.trim();
        if (
          HEX_COLOR_PATTERN.test(trimmed) ||
          FUNCTIONAL_COLOR_PATTERN.test(trimmed) ||
          NAMED_COLOR_KEYWORDS.has(trimmed.toLowerCase())
        ) {
          return null;
        }
        return `Invalid color value "${value}". Expected hex, functional CSS color, or valid color keyword.`;
      }
      if (isPlainObject(value)) {
        if (
          typeof value.colorSpace === "string" &&
          value.colorSpace.trim().length > 0 &&
          Array.isArray(value.components) &&
          value.components.length >= 3 &&
          value.components.every(
            (item) =>
              (typeof item === "number" && Number.isFinite(item)) ||
              item === "none"
          )
        ) {
          if (
            value.alpha !== undefined &&
            (typeof value.alpha !== "number" ||
              !Number.isFinite(value.alpha) ||
              value.alpha < 0 ||
              value.alpha > 1)
          ) {
            return "Structured color alpha must be a finite number between 0 and 1.";
          }
          return null;
        }
      }
      return "Invalid color token value.";
    }

    case "dimension": {
      if (typeof value === "string") {
        if (DIMENSION_STRING_PATTERN.test(value.trim())) {
          return null;
        }
        return `Invalid dimension value "${value}". Expected numeric value with valid CSS unit.`;
      }
      if (isPlainObject(value)) {
        if (
          typeof value.value === "number" &&
          Number.isFinite(value.value) &&
          typeof value.unit === "string" &&
          DIMENSION_UNIT_SET.has(value.unit)
        ) {
          return null;
        }
      }
      return "Invalid dimension token value.";
    }

    case "fontFamily": {
      if (typeof value === "string" && value.trim().length > 0) {
        return null;
      }
      if (
        Array.isArray(value) &&
        value.length > 0 &&
        value.every(
          (item) => typeof item === "string" && item.trim().length > 0
        )
      ) {
        return null;
      }
      return "fontFamily must be a non-empty string or non-empty array of strings.";
    }

    case "fontWeight": {
      if (typeof value === "number") {
        if (Number.isFinite(value) && value >= 1 && value <= 1000) {
          return null;
        }
        return "Numeric fontWeight must be between 1 and 1000.";
      }
      if (
        typeof value === "string" &&
        FONT_WEIGHT_KEYWORDS.has(value.trim().toLowerCase())
      ) {
        return null;
      }
      return "Invalid fontWeight token value.";
    }

    case "duration": {
      if (typeof value === "string") {
        if (DURATION_STRING_PATTERN.test(value.trim())) {
          return null;
        }
        return `Invalid duration value "${value}". Expected non-negative number with "ms" or "s".`;
      }
      if (isPlainObject(value)) {
        if (
          typeof value.value === "number" &&
          Number.isFinite(value.value) &&
          value.value >= 0 &&
          typeof value.unit === "string" &&
          DURATION_UNIT_SET.has(value.unit)
        ) {
          return null;
        }
      }
      return "Invalid duration token value.";
    }

    case "cubicBezier": {
      if (
        Array.isArray(value) &&
        value.length === 4 &&
        value.every((n) => typeof n === "number" && Number.isFinite(n))
      ) {
        const x1 = value[0] as number;
        const x2 = value[2] as number;
        if (x1 >= 0 && x1 <= 1 && x2 >= 0 && x2 <= 1) {
          return null;
        }
        return "cubicBezier x1 and x2 control points must be within [0, 1].";
      }
      return "cubicBezier must be a 4-number tuple [x1, y1, x2, y2].";
    }

    case "number": {
      if (typeof value === "number" && Number.isFinite(value)) {
        return null;
      }
      return "number token must be a finite number.";
    }

    case "strokeStyle": {
      if (
        typeof value === "string" &&
        STROKE_STYLE_KEYWORDS.has(value.trim().toLowerCase())
      ) {
        return null;
      }
      if (isPlainObject(value)) {
        if (
          Array.isArray(value.dashArray) &&
          value.dashArray.length > 0 &&
          value.dashArray.every(
            (item) => validateDtcgValueByType("dimension", item) === null
          ) &&
          typeof value.lineCap === "string" &&
          LINE_CAP_KEYWORDS.has(value.lineCap)
        ) {
          return null;
        }
      }
      return "Invalid strokeStyle token value.";
    }

    case "border": {
      if (!isPlainObject(value)) {
        return "border token must be an object with color, width, and style.";
      }
      const colorErr = validateDtcgValueByType("color", value.color);
      if (colorErr !== null) {
        return `Invalid border.color: ${colorErr}`;
      }
      const widthErr = validateDtcgValueByType("dimension", value.width);
      if (widthErr !== null) {
        return `Invalid border.width: ${widthErr}`;
      }
      const styleErr = validateDtcgValueByType("strokeStyle", value.style);
      if (styleErr !== null) {
        return `Invalid border.style: ${styleErr}`;
      }
      return null;
    }

    case "transition": {
      if (!isPlainObject(value)) {
        return "transition token must be an object with duration, delay, and timingFunction.";
      }
      const durationErr = validateDtcgValueByType("duration", value.duration);
      if (durationErr !== null) {
        return `Invalid transition.duration: ${durationErr}`;
      }
      if (value.delay !== undefined) {
        const delayErr = validateDtcgValueByType("duration", value.delay);
        if (delayErr !== null) {
          return `Invalid transition.delay: ${delayErr}`;
        }
      }
      const timingErr = validateDtcgValueByType(
        "cubicBezier",
        value.timingFunction
      );
      if (timingErr !== null) {
        return `Invalid transition.timingFunction: ${timingErr}`;
      }
      return null;
    }

    case "shadow": {
      if (Array.isArray(value)) {
        if (value.length === 0) {
          return "shadow array must not be empty.";
        }
        for (let i = 0; i < value.length; i += 1) {
          const itemErr = validateShadowObject(value[i]);
          if (itemErr !== null) {
            return `Invalid shadow[${String(i)}]: ${itemErr}`;
          }
        }
        return null;
      }
      return validateShadowObject(value);
    }

    case "gradient": {
      if (!Array.isArray(value) || value.length === 0) {
        return "gradient token must be a non-empty array of color stops.";
      }
      for (let i = 0; i < value.length; i += 1) {
        const stop = value[i];
        if (!isPlainObject(stop)) {
          return `Invalid gradient[${String(i)}]: must be an object.`;
        }
        const colorErr = validateDtcgValueByType("color", stop.color);
        if (colorErr !== null) {
          return `Invalid gradient[${String(i)}].color: ${colorErr}`;
        }
        if (
          typeof stop.position !== "number" ||
          !Number.isFinite(stop.position) ||
          stop.position < 0 ||
          stop.position > 1
        ) {
          return `Invalid gradient[${String(i)}].position: must be a number in [0, 1].`;
        }
      }
      return null;
    }

    case "typography": {
      if (!isPlainObject(value)) {
        return "typography token must be an object.";
      }
      const familyErr = validateDtcgValueByType("fontFamily", value.fontFamily);
      if (familyErr !== null) {
        return `Invalid typography.fontFamily: ${familyErr}`;
      }
      const sizeErr = validateDtcgValueByType("dimension", value.fontSize);
      if (sizeErr !== null) {
        return `Invalid typography.fontSize: ${sizeErr}`;
      }
      if (value.fontWeight !== undefined) {
        const weightErr = validateDtcgValueByType(
          "fontWeight",
          value.fontWeight
        );
        if (weightErr !== null) {
          return `Invalid typography.fontWeight: ${weightErr}`;
        }
      }
      if (value.letterSpacing !== undefined) {
        const spacingErr = validateDtcgValueByType(
          "dimension",
          value.letterSpacing
        );
        if (spacingErr !== null) {
          return `Invalid typography.letterSpacing: ${spacingErr}`;
        }
      }
      if (value.lineHeight !== undefined) {
        const isNum =
          typeof value.lineHeight === "number" &&
          Number.isFinite(value.lineHeight) &&
          value.lineHeight > 0;
        const isDim =
          validateDtcgValueByType("dimension", value.lineHeight) === null;
        if (!isNum && !isDim) {
          return "Invalid typography.lineHeight: must be a positive number or dimension.";
        }
      }
      return null;
    }

    case "string": {
      if (typeof value === "string") {
        return null;
      }
      return "string token must be a string.";
    }
  }
};

export const validateCompileTokensRequest = (
  input: unknown
): ValidationResult<CompileTokensRequest> => {
  const issues: ValidationIssue[] = [];

  if (!isPlainObject(input)) {
    return {
      ok: false,
      issues: [
        {
          code: "INVALID_REQUEST_BODY",
          path: "$",
          message: "Request body must be a plain JSON object.",
        },
      ],
    };
  }

  for (const key of Object.getOwnPropertyNames(input)) {
    if (isPrototypePollutionKey(key)) {
      issues.push({
        code: "PROTOTYPE_POLLUTION_KEY",
        path: key,
        message: `Forbidden key "${key}" is not allowed.`,
      });
    }
  }

  if (input.schemaVersion !== "1.0.0") {
    issues.push({
      code: "INVALID_SCHEMA_VERSION",
      path: "schemaVersion",
      message: 'schemaVersion must be "1.0.0".',
    });
  }

  if (input.contractId !== undefined && input.contractId !== DTCG_CONTRACT_ID) {
    issues.push({
      code: "INVALID_CONTRACT_ID",
      path: "contractId",
      message: `contractId must be "${DTCG_CONTRACT_ID}".`,
    });
  }

  if (
    input.astContractId !== undefined &&
    input.astContractId !== AST_TAGGER_CONTRACT_ID
  ) {
    issues.push({
      code: "INVALID_AST_CONTRACT_ID",
      path: "astContractId",
      message: `astContractId must be "${AST_TAGGER_CONTRACT_ID}".`,
    });
  }

  if (
    typeof input.tenantId !== "string" ||
    !TENANT_ID_PATTERN.test(input.tenantId)
  ) {
    issues.push({
      code: "INVALID_TENANT_ID",
      path: "tenantId",
      message:
        "tenantId must be a non-empty alphanumeric/hyphen/underscore string up to 128 characters.",
    });
  }

  if (
    typeof input.idempotencyKey !== "string" ||
    !IDEMPOTENCY_KEY_PATTERN.test(input.idempotencyKey)
  ) {
    issues.push({
      code: "INVALID_IDEMPOTENCY_KEY",
      path: "idempotencyKey",
      message:
        "idempotencyKey must be 8 to 256 characters using alphanumeric, dot, underscore, colon, or hyphen.",
    });
  }

  if (!isPlainObject(input.tokens)) {
    issues.push({
      code: "INVALID_TOKENS",
      path: "tokens",
      message: "tokens must be a plain object.",
    });
  } else {
    scanObjectForPrototypePollution(
      input.tokens,
      "tokens",
      issues,
      0,
      new Set<object>()
    );
    try {
      const serialized = JSON.stringify(input.tokens);
      const byteLength = UTF8_ENCODER.encode(serialized).byteLength;
      if (byteLength > COMPLEXITY_BOUNDS.MAX_PAYLOAD_BYTES) {
        issues.push({
          code: "PAYLOAD_TOO_LARGE",
          path: "tokens",
          message: `tokens payload (${String(byteLength)} bytes) exceeds MAX_PAYLOAD_BYTES (${String(COMPLEXITY_BOUNDS.MAX_PAYLOAD_BYTES)}).`,
        });
      }
    } catch {
      issues.push({
        code: "UNSERIALIZABLE_TOKENS",
        path: "tokens",
        message: "tokens payload could not be serialized to JSON.",
      });
    }
  }

  const validatedAstRules: AstTagRule[] = [];
  if (input.astRules !== undefined) {
    if (!Array.isArray(input.astRules)) {
      issues.push({
        code: "INVALID_AST_RULES",
        path: "astRules",
        message: "astRules must be an array.",
      });
    } else {
      for (let i = 0; i < input.astRules.length; i += 1) {
        const rulePath = `astRules[${String(i)}]`;
        const rule = input.astRules[i];
        if (!isPlainObject(rule)) {
          issues.push({
            code: "INVALID_AST_RULE",
            path: rulePath,
            message: "Each AST tag rule must be a plain object.",
          });
          continue;
        }
        if (
          typeof rule.selector !== "string" ||
          rule.selector.trim().length === 0 ||
          rule.selector.length > 512
        ) {
          issues.push({
            code: "INVALID_AST_SELECTOR",
            path: `${rulePath}.selector`,
            message:
              "selector must be a non-empty string up to 512 characters.",
          });
        }
        if (typeof rule.tag !== "string" || !AST_TAG_PATTERN.test(rule.tag)) {
          issues.push({
            code: "INVALID_AST_TAG",
            path: `${rulePath}.tag`,
            message: "tag must be a valid identifier up to 128 characters.",
          });
        }
        const bindings: Record<string, string> = {};
        if (!isPlainObject(rule.tokenBindings)) {
          issues.push({
            code: "INVALID_AST_BINDINGS",
            path: `${rulePath}.tokenBindings`,
            message: "tokenBindings must be a plain object of string pairs.",
          });
        } else {
          for (const bindingKey of Object.getOwnPropertyNames(
            rule.tokenBindings
          )) {
            if (isPrototypePollutionKey(bindingKey)) {
              issues.push({
                code: "PROTOTYPE_POLLUTION_KEY",
                path: `${rulePath}.tokenBindings.${bindingKey}`,
                message: `Forbidden key "${bindingKey}" is not allowed.`,
              });
              continue;
            }
            const bindingValue = rule.tokenBindings[bindingKey];
            if (
              typeof bindingValue !== "string" ||
              bindingValue.trim().length === 0
            ) {
              issues.push({
                code: "INVALID_AST_BINDING_VALUE",
                path: `${rulePath}.tokenBindings.${bindingKey}`,
                message:
                  "Token binding target must be a non-empty string path.",
              });
            } else {
              bindings[bindingKey] = bindingValue.trim();
            }
          }
        }
        if (
          rule.priority !== undefined &&
          (typeof rule.priority !== "number" || !Number.isFinite(rule.priority))
        ) {
          issues.push({
            code: "INVALID_AST_PRIORITY",
            path: `${rulePath}.priority`,
            message: "priority must be a finite number.",
          });
        }
        if (typeof rule.selector === "string" && typeof rule.tag === "string") {
          validatedAstRules.push({
            selector: rule.selector.trim(),
            tag: rule.tag,
            tokenBindings: bindings,
            ...(typeof rule.priority === "number"
              ? { priority: rule.priority }
              : {}),
          });
        }
      }
    }
  }

  let validatedOptions: CompileTokensRequest["options"];
  if (input.options !== undefined) {
    if (!isPlainObject(input.options)) {
      issues.push({
        code: "INVALID_OPTIONS",
        path: "options",
        message: "options must be a plain object.",
      });
    } else {
      const opts: NonNullable<CompileTokensRequest["options"]> = {};
      if (input.options.cssPrefix !== undefined) {
        if (
          typeof input.options.cssPrefix !== "string" ||
          !CSS_PREFIX_PATTERN.test(input.options.cssPrefix)
        ) {
          issues.push({
            code: "INVALID_CSS_PREFIX",
            path: "options.cssPrefix",
            message:
              "cssPrefix must start with a letter and contain only alphanumeric, hyphen, or underscore characters (max 64).",
          });
        } else {
          opts.cssPrefix = input.options.cssPrefix;
        }
      }
      if (input.options.strictMode !== undefined) {
        if (typeof input.options.strictMode !== "boolean") {
          issues.push({
            code: "INVALID_STRICT_MODE",
            path: "options.strictMode",
            message: "strictMode must be a boolean.",
          });
        } else {
          opts.strictMode = input.options.strictMode;
        }
      }
      if (input.options.offlineFallback !== undefined) {
        if (typeof input.options.offlineFallback !== "boolean") {
          issues.push({
            code: "INVALID_OFFLINE_FALLBACK",
            path: "options.offlineFallback",
            message: "offlineFallback must be a boolean.",
          });
        } else {
          opts.offlineFallback = input.options.offlineFallback;
        }
      }
      if (input.options.maxDepth !== undefined) {
        if (
          typeof input.options.maxDepth !== "number" ||
          !Number.isInteger(input.options.maxDepth) ||
          input.options.maxDepth < 1 ||
          input.options.maxDepth > COMPLEXITY_BOUNDS.MAX_DEPTH
        ) {
          issues.push({
            code: "INVALID_MAX_DEPTH",
            path: "options.maxDepth",
            message: `maxDepth must be an integer between 1 and ${String(COMPLEXITY_BOUNDS.MAX_DEPTH)}.`,
          });
        } else {
          opts.maxDepth = input.options.maxDepth;
        }
      }
      if (input.options.maxNodes !== undefined) {
        if (
          typeof input.options.maxNodes !== "number" ||
          !Number.isInteger(input.options.maxNodes) ||
          input.options.maxNodes < 1 ||
          input.options.maxNodes > COMPLEXITY_BOUNDS.MAX_NODES
        ) {
          issues.push({
            code: "INVALID_MAX_NODES",
            path: "options.maxNodes",
            message: `maxNodes must be an integer between 1 and ${String(COMPLEXITY_BOUNDS.MAX_NODES)}.`,
          });
        } else {
          opts.maxNodes = input.options.maxNodes;
        }
      }
      validatedOptions = opts;
    }
  }

  if (issues.length > 0) {
    return { ok: false, issues };
  }

  const validated: CompileTokensRequest = {
    schemaVersion: "1.0.0",
    contractId: DTCG_CONTRACT_ID,
    astContractId: AST_TAGGER_CONTRACT_ID,
    tenantId: input.tenantId as string,
    idempotencyKey: input.idempotencyKey as string,
    tokens: input.tokens as Record<string, unknown>,
    ...(input.astRules !== undefined ? { astRules: validatedAstRules } : {}),
    ...(validatedOptions !== undefined ? { options: validatedOptions } : {}),
  };

  return { ok: true, data: validated };
};
