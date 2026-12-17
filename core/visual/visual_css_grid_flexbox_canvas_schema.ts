/* oxlint-disable unicorn/filename-case */
export const VISUAL_CANVAS_OWNER = "OWN-13" as const;
export const VISUAL_CANVAS_FEATURE_ID = "R05-F02" as const;
export const VISUAL_CANVAS_EVENT_TYPE =
  "com.atelier.r05.visual_css_grid_flexbox_canvas.v1" as const;
export const VISUAL_CANVAS_ENDPOINT =
  "/api/v2/rj_webstudio/visual-css-grid-flexbox-canvas" as const;
export const VISUAL_CANVAS_ENTITY = "rj_webstudio_core_f02_state_f02" as const;
export const VISUAL_CANVAS_CONTRACTS = [
  "contracts.design.tokens.dtcg.v1",
  "contracts.ast.tagger.v1",
] as const;

export const MAX_PAYLOAD_BYTES = 1024 * 1024;
export const MAX_NODES_PER_BATCH = 2000;
export const MAX_TREE_DEPTH = 32;
export const MAX_GRID_TRACKS = 64;
export const MAX_BREAKPOINTS = 12;

export const F02_STATE_STATUS = {
  PENDING: "PENDING",
  VALIDATING: "VALIDATING",
  TRANSFORMING: "TRANSFORMING",
  CHECKPOINTED: "CHECKPOINTED",
  COMPLETED: "COMPLETED",
  DEGRADED_FALLBACK: "DEGRADED_FALLBACK",
  FAILED: "FAILED",
} as const;

export type F02StateStatus =
  (typeof F02_STATE_STATUS)[keyof typeof F02_STATE_STATUS];

export const ALLOWED_STATE_TRANSITIONS: Readonly<
  Record<F02StateStatus, readonly F02StateStatus[]>
> = {
  PENDING: [F02_STATE_STATUS.VALIDATING, F02_STATE_STATUS.FAILED],
  VALIDATING: [
    F02_STATE_STATUS.TRANSFORMING,
    F02_STATE_STATUS.DEGRADED_FALLBACK,
    F02_STATE_STATUS.FAILED,
  ],
  TRANSFORMING: [
    F02_STATE_STATUS.CHECKPOINTED,
    F02_STATE_STATUS.DEGRADED_FALLBACK,
    F02_STATE_STATUS.FAILED,
  ],
  CHECKPOINTED: [
    F02_STATE_STATUS.COMPLETED,
    F02_STATE_STATUS.DEGRADED_FALLBACK,
    F02_STATE_STATUS.FAILED,
  ],
  COMPLETED: [],
  DEGRADED_FALLBACK: [],
  FAILED: [],
};

export const VISUAL_CANVAS_ERROR_CODES = {
  FORBIDDEN_TENANT_ACCESS: "OWN13_FORBIDDEN_TENANT_ACCESS",
  PROVIDER_UNAVAILABLE: "OWN13_PROVIDER_UNAVAILABLE",
  INVALID_PAYLOAD: "OWN13_INVALID_PAYLOAD",
  PAYLOAD_TOO_LARGE: "OWN13_PAYLOAD_TOO_LARGE",
  NOT_FOUND: "OWN13_RECORD_NOT_FOUND",
  METHOD_NOT_ALLOWED: "OWN13_METHOD_NOT_ALLOWED",
  FEATURE_DISABLED: "OWN13_FEATURE_DISABLED",
  BACKPRESSURE_OVERLOAD: "OWN13_BACKPRESSURE_OVERLOAD",
} as const;

export type VisualCanvasErrorCode =
  (typeof VISUAL_CANVAS_ERROR_CODES)[keyof typeof VISUAL_CANVAS_ERROR_CODES];

export const LAYOUT_DISPLAY_MODES = [
  "grid",
  "inline-grid",
  "flex",
  "inline-flex",
] as const;

export type LayoutDisplayMode = (typeof LAYOUT_DISPLAY_MODES)[number];

export const CSS_ALIGNMENT_VALUES = [
  "start",
  "end",
  "center",
  "stretch",
  "baseline",
  "space-between",
  "space-around",
  "space-evenly",
  "normal",
] as const;

export type CssAlignmentValue = (typeof CSS_ALIGNMENT_VALUES)[number];

export const GRID_TRACK_UNITS = [
  "fr",
  "px",
  "%",
  "rem",
  "em",
  "auto",
  "min-content",
  "max-content",
  "minmax",
] as const;

export type GridTrackUnit = (typeof GRID_TRACK_UNITS)[number];

export const GRID_AUTO_FLOW_VALUES = [
  "row",
  "column",
  "dense",
  "row dense",
  "column dense",
] as const;

export type GridAutoFlow = (typeof GRID_AUTO_FLOW_VALUES)[number];

export const FLEX_DIRECTION_VALUES = [
  "row",
  "row-reverse",
  "column",
  "column-reverse",
] as const;

export type FlexDirection = (typeof FLEX_DIRECTION_VALUES)[number];

export const FLEX_WRAP_VALUES = ["nowrap", "wrap", "wrap-reverse"] as const;

export type FlexWrap = (typeof FLEX_WRAP_VALUES)[number];

export interface GridTrackSpec {
  readonly size: number | null;
  readonly unit: GridTrackUnit;
  readonly min?: string;
  readonly max?: string;
  readonly repeat?: number;
  readonly name?: string;
}

export interface GridLayoutSpec {
  readonly columns: readonly GridTrackSpec[];
  readonly rows: readonly GridTrackSpec[];
  readonly areas?: readonly (readonly string[])[];
  readonly autoFlow?: GridAutoFlow;
  readonly gap?: string;
  readonly rowGap?: string;
  readonly columnGap?: string;
  readonly justifyItems?: CssAlignmentValue;
  readonly alignItems?: CssAlignmentValue;
  readonly justifyContent?: CssAlignmentValue;
  readonly alignContent?: CssAlignmentValue;
}

export interface FlexLayoutSpec {
  readonly direction: FlexDirection;
  readonly wrap?: FlexWrap;
  readonly justifyContent?: CssAlignmentValue;
  readonly alignItems?: CssAlignmentValue;
  readonly alignContent?: CssAlignmentValue;
  readonly gap?: string;
  readonly rowGap?: string;
  readonly columnGap?: string;
  readonly grow?: number;
  readonly shrink?: number;
  readonly basis?: string;
}

export interface ResponsiveBreakpointOverride {
  readonly name: string;
  readonly minWidthPx: number;
  readonly maxWidthPx?: number;
  readonly grid?: GridLayoutSpec;
  readonly flex?: FlexLayoutSpec;
}

export interface DesignTokenBinding {
  readonly tokenPath: string;
  readonly cssProperty: string;
  readonly fallbackValue?: string;
}

export interface AstNodeTag {
  readonly astId: string;
  readonly semanticRole: string;
  readonly contractVersion?: "contracts.ast.tagger.v1";
}

export interface VisualLayoutNode {
  readonly id: string;
  readonly display: LayoutDisplayMode;
  readonly selector?: string;
  readonly grid?: GridLayoutSpec;
  readonly flex?: FlexLayoutSpec;
  readonly breakpoints?: readonly ResponsiveBreakpointOverride[];
  readonly tokenBindings?: readonly DesignTokenBinding[];
  readonly astTag?: AstNodeTag;
  readonly children?: readonly VisualLayoutNode[];
}

export interface VisualCanvasTransformOptions {
  readonly minify?: boolean;
  readonly includeSourceMapComments?: boolean;
  readonly deterministicCache?: boolean;
  readonly streamChunkSize?: number;
}

export interface VisualCanvasTransformRequest {
  readonly tenantId: string;
  readonly canvasId: string;
  readonly idempotencyKey: string;
  readonly correlationId?: string;
  readonly nodes: readonly VisualLayoutNode[];
  readonly options?: VisualCanvasTransformOptions;
}

export interface CompiledNodeRule {
  readonly nodeId: string;
  readonly selector: string;
  readonly display: LayoutDisplayMode;
  readonly cssDeclarations: readonly string[];
  readonly mediaQueries: readonly string[];
  readonly tokenRefs: readonly string[];
  readonly astId: string | null;
}

export interface StateTransitionAuditEntry {
  readonly from: F02StateStatus | null;
  readonly to: F02StateStatus;
  readonly timestamp: string;
  readonly checksum: string;
  readonly note?: string;
}

export interface VisualCanvasTransformResult {
  readonly recordId: string;
  readonly tenantId: string;
  readonly canvasId: string;
  readonly idempotencyKey: string;
  readonly status: F02StateStatus;
  readonly cssText: string;
  readonly compiledNodes: readonly CompiledNodeRule[];
  readonly contentHash: string;
  readonly auditChecksum: string;
  readonly cacheHit: boolean;
  readonly degradedFallback: boolean;
  readonly durationMs: number;
  readonly nodeCount: number;
  readonly transitions: readonly StateTransitionAuditEntry[];
}

export interface PersistedF02StateRecord {
  readonly id: string;
  readonly tenant_id: string;
  readonly idempotency_key: string;
  readonly status: F02StateStatus;
  readonly payload_json: string;
  readonly audit_checksum: string;
  readonly created_at: string;
  readonly updated_at: string;
}

export interface VisualCanvasErrorEnvelope {
  readonly ok: false;
  readonly error: {
    readonly code: VisualCanvasErrorCode;
    readonly message: string;
    readonly status: number;
    readonly owner: typeof VISUAL_CANVAS_OWNER;
    readonly feature: typeof VISUAL_CANVAS_FEATURE_ID;
    readonly correlationId: string;
    readonly retryable: boolean;
    readonly details?: Readonly<Record<string, unknown>>;
  };
}

export type ValidationResult<T> =
  | { readonly ok: true; readonly value: T }
  | {
      readonly ok: false;
      readonly code: VisualCanvasErrorCode;
      readonly message: string;
      readonly status: number;
      readonly details?: Readonly<Record<string, unknown>>;
    };

const FORBIDDEN_KEYS = new Set(["__proto__", "constructor", "prototype"]);
const SAFE_IDENTIFIER_PATTERN = /^[a-zA-Z0-9._:-]{1,128}$/;
const SAFE_SELECTOR_PATTERN = /^[a-zA-Z0-9._#:\-\[\]="'\s>+~]{1,256}$/;
const SAFE_CSS_VALUE_PATTERN = /^[a-zA-Z0-9.%()_\-,\s/]{1,128}$/;
const SAFE_CSS_PROP_PATTERN = /^(--)?[a-zA-Z][a-zA-Z0-9-]{0,63}$/;
const SAFE_TOKEN_PATH_PATTERN = /^[a-zA-Z0-9._-]{1,128}$/;
const SAFE_AREA_NAME_PATTERN = /^(\.|[a-zA-Z_][a-zA-Z0-9_-]{0,63})$/;

const isPlainRecord = (value: unknown): value is Record<string, unknown> => {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return false;
  }
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
};

const isOneOf = <T extends string>(
  value: unknown,
  allowed: readonly T[]
): value is T => {
  return typeof value === "string" && allowed.includes(value as T);
};

export const containsPrototypePollutionKey = (
  value: unknown,
  depth = 0
): boolean => {
  if (depth > MAX_TREE_DEPTH + 8) {
    return true;
  }
  if (Array.isArray(value)) {
    for (const item of value) {
      if (containsPrototypePollutionKey(item, depth + 1)) {
        return true;
      }
    }
    return false;
  }
  if (typeof value === "object" && value !== null) {
    const ownKeys = Object.getOwnPropertyNames(value);
    for (const key of ownKeys) {
      if (FORBIDDEN_KEYS.has(key)) {
        return true;
      }
      const nested = (value as Record<string, unknown>)[key];
      if (containsPrototypePollutionKey(nested, depth + 1)) {
        return true;
      }
    }
  }
  return false;
};

export const validatePayloadByteSize = (
  rawBody: string | Uint8Array
): ValidationResult<number> => {
  const byteLength =
    typeof rawBody === "string"
      ? Buffer.byteLength(rawBody, "utf8")
      : rawBody.byteLength;
  if (byteLength > MAX_PAYLOAD_BYTES) {
    return {
      ok: false,
      code: VISUAL_CANVAS_ERROR_CODES.PAYLOAD_TOO_LARGE,
      message: `Payload size ${byteLength} bytes exceeds maximum ${MAX_PAYLOAD_BYTES} bytes`,
      status: 413,
      details: { byteLength, maxPayloadBytes: MAX_PAYLOAD_BYTES },
    };
  }
  return { ok: true, value: byteLength };
};

const validateSafeCssValue = (
  value: unknown,
  fieldPath: string
): ValidationResult<string> => {
  if (typeof value !== "string" || !SAFE_CSS_VALUE_PATTERN.test(value.trim())) {
    return {
      ok: false,
      code: VISUAL_CANVAS_ERROR_CODES.INVALID_PAYLOAD,
      message: `Invalid CSS value at ${fieldPath}`,
      status: 400,
    };
  }
  return { ok: true, value: value.trim() };
};

const validateGridTrack = (
  raw: unknown,
  fieldPath: string
): ValidationResult<GridTrackSpec> => {
  if (!isPlainRecord(raw)) {
    return {
      ok: false,
      code: VISUAL_CANVAS_ERROR_CODES.INVALID_PAYLOAD,
      message: `Grid track must be an object at ${fieldPath}`,
      status: 400,
    };
  }
  if (!isOneOf(raw.unit, GRID_TRACK_UNITS)) {
    return {
      ok: false,
      code: VISUAL_CANVAS_ERROR_CODES.INVALID_PAYLOAD,
      message: `Invalid grid track unit at ${fieldPath}.unit`,
      status: 400,
    };
  }

  let size: number | null = null;
  if (raw.size !== null && raw.size !== undefined) {
    if (
      typeof raw.size !== "number" ||
      !Number.isFinite(raw.size) ||
      raw.size < 0
    ) {
      return {
        ok: false,
        code: VISUAL_CANVAS_ERROR_CODES.INVALID_PAYLOAD,
        message: `Grid track size must be a non-negative finite number or null at ${fieldPath}.size`,
        status: 400,
      };
    }
    size = raw.size;
  }

  let min: string | undefined;
  if (raw.min !== undefined) {
    const validatedMin = validateSafeCssValue(raw.min, `${fieldPath}.min`);
    if (!validatedMin.ok) {
      return validatedMin;
    }
    min = validatedMin.value;
  }

  let max: string | undefined;
  if (raw.max !== undefined) {
    const validatedMax = validateSafeCssValue(raw.max, `${fieldPath}.max`);
    if (!validatedMax.ok) {
      return validatedMax;
    }
    max = validatedMax.value;
  }

  let repeat: number | undefined;
  if (raw.repeat !== undefined) {
    if (
      typeof raw.repeat !== "number" ||
      !Number.isInteger(raw.repeat) ||
      raw.repeat < 1 ||
      raw.repeat > MAX_GRID_TRACKS
    ) {
      return {
        ok: false,
        code: VISUAL_CANVAS_ERROR_CODES.INVALID_PAYLOAD,
        message: `Grid track repeat must be an integer between 1 and ${MAX_GRID_TRACKS} at ${fieldPath}.repeat`,
        status: 400,
      };
    }
    repeat = raw.repeat;
  }

  let name: string | undefined;
  if (raw.name !== undefined) {
    if (
      typeof raw.name !== "string" ||
      !SAFE_AREA_NAME_PATTERN.test(raw.name)
    ) {
      return {
        ok: false,
        code: VISUAL_CANVAS_ERROR_CODES.INVALID_PAYLOAD,
        message: `Invalid grid track name at ${fieldPath}.name`,
        status: 400,
      };
    }
    name = raw.name;
  }

  if (raw.unit === "minmax" && (!min || !max)) {
    return {
      ok: false,
      code: VISUAL_CANVAS_ERROR_CODES.INVALID_PAYLOAD,
      message: `minmax track requires both min and max at ${fieldPath}`,
      status: 400,
    };
  }

  return {
    ok: true,
    value: {
      size,
      unit: raw.unit,
      ...(min !== undefined ? { min } : {}),
      ...(max !== undefined ? { max } : {}),
      ...(repeat !== undefined ? { repeat } : {}),
      ...(name !== undefined ? { name } : {}),
    },
  };
};

const validateGridSpec = (
  raw: unknown,
  fieldPath: string
): ValidationResult<GridLayoutSpec> => {
  if (!isPlainRecord(raw)) {
    return {
      ok: false,
      code: VISUAL_CANVAS_ERROR_CODES.INVALID_PAYLOAD,
      message: `Grid spec must be an object at ${fieldPath}`,
      status: 400,
    };
  }
  if (!Array.isArray(raw.columns) || raw.columns.length > MAX_GRID_TRACKS) {
    return {
      ok: false,
      code: VISUAL_CANVAS_ERROR_CODES.INVALID_PAYLOAD,
      message: `Grid columns must be an array of at most ${MAX_GRID_TRACKS} tracks at ${fieldPath}.columns`,
      status: 400,
    };
  }
  if (!Array.isArray(raw.rows) || raw.rows.length > MAX_GRID_TRACKS) {
    return {
      ok: false,
      code: VISUAL_CANVAS_ERROR_CODES.INVALID_PAYLOAD,
      message: `Grid rows must be an array of at most ${MAX_GRID_TRACKS} tracks at ${fieldPath}.rows`,
      status: 400,
    };
  }

  const columns: GridTrackSpec[] = [];
  for (let i = 0; i < raw.columns.length; i += 1) {
    const track = validateGridTrack(
      raw.columns[i],
      `${fieldPath}.columns[${i}]`
    );
    if (!track.ok) {
      return track;
    }
    columns.push(track.value);
  }

  const rows: GridTrackSpec[] = [];
  for (let i = 0; i < raw.rows.length; i += 1) {
    const track = validateGridTrack(raw.rows[i], `${fieldPath}.rows[${i}]`);
    if (!track.ok) {
      return track;
    }
    rows.push(track.value);
  }

  let areas: string[][] | undefined;
  if (raw.areas !== undefined) {
    if (!Array.isArray(raw.areas) || raw.areas.length > MAX_GRID_TRACKS) {
      return {
        ok: false,
        code: VISUAL_CANVAS_ERROR_CODES.INVALID_PAYLOAD,
        message: `Invalid grid areas at ${fieldPath}.areas`,
        status: 400,
      };
    }
    areas = [];
    let expectedCols: number | null = null;
    for (let r = 0; r < raw.areas.length; r += 1) {
      const row = raw.areas[r];
      if (
        !Array.isArray(row) ||
        row.length === 0 ||
        row.length > MAX_GRID_TRACKS
      ) {
        return {
          ok: false,
          code: VISUAL_CANVAS_ERROR_CODES.INVALID_PAYLOAD,
          message: `Invalid grid areas row at ${fieldPath}.areas[${r}]`,
          status: 400,
        };
      }
      if (expectedCols === null) {
        expectedCols = row.length;
      } else if (row.length !== expectedCols) {
        return {
          ok: false,
          code: VISUAL_CANVAS_ERROR_CODES.INVALID_PAYLOAD,
          message: `Grid areas matrix must be rectangular at ${fieldPath}.areas[${r}]`,
          status: 400,
        };
      }
      const validatedRow: string[] = [];
      for (let c = 0; c < row.length; c += 1) {
        const cell = row[c];
        if (typeof cell !== "string" || !SAFE_AREA_NAME_PATTERN.test(cell)) {
          return {
            ok: false,
            code: VISUAL_CANVAS_ERROR_CODES.INVALID_PAYLOAD,
            message: `Invalid grid area token at ${fieldPath}.areas[${r}][${c}]`,
            status: 400,
          };
        }
        validatedRow.push(cell);
      }
      areas.push(validatedRow);
    }
  }

  let autoFlow: GridAutoFlow | undefined;
  if (raw.autoFlow !== undefined) {
    if (!isOneOf(raw.autoFlow, GRID_AUTO_FLOW_VALUES)) {
      return {
        ok: false,
        code: VISUAL_CANVAS_ERROR_CODES.INVALID_PAYLOAD,
        message: `Invalid grid autoFlow at ${fieldPath}.autoFlow`,
        status: 400,
      };
    }
    autoFlow = raw.autoFlow;
  }

  const optionalCssFields: {
    gap?: string;
    rowGap?: string;
    columnGap?: string;
  } = {};
  for (const key of ["gap", "rowGap", "columnGap"] as const) {
    if (raw[key] !== undefined) {
      const res = validateSafeCssValue(raw[key], `${fieldPath}.${key}`);
      if (!res.ok) {
        return res;
      }
      optionalCssFields[key] = res.value;
    }
  }

  const optionalAlignFields: {
    justifyItems?: CssAlignmentValue;
    alignItems?: CssAlignmentValue;
    justifyContent?: CssAlignmentValue;
    alignContent?: CssAlignmentValue;
  } = {};
  for (const key of [
    "justifyItems",
    "alignItems",
    "justifyContent",
    "alignContent",
  ] as const) {
    if (raw[key] !== undefined) {
      if (!isOneOf(raw[key], CSS_ALIGNMENT_VALUES)) {
        return {
          ok: false,
          code: VISUAL_CANVAS_ERROR_CODES.INVALID_PAYLOAD,
          message: `Invalid alignment value at ${fieldPath}.${key}`,
          status: 400,
        };
      }
      optionalAlignFields[key] = raw[key];
    }
  }

  return {
    ok: true,
    value: {
      columns,
      rows,
      ...(areas !== undefined ? { areas } : {}),
      ...(autoFlow !== undefined ? { autoFlow } : {}),
      ...optionalCssFields,
      ...optionalAlignFields,
    },
  };
};

const validateFlexSpec = (
  raw: unknown,
  fieldPath: string
): ValidationResult<FlexLayoutSpec> => {
  if (!isPlainRecord(raw)) {
    return {
      ok: false,
      code: VISUAL_CANVAS_ERROR_CODES.INVALID_PAYLOAD,
      message: `Flex spec must be an object at ${fieldPath}`,
      status: 400,
    };
  }
  if (!isOneOf(raw.direction, FLEX_DIRECTION_VALUES)) {
    return {
      ok: false,
      code: VISUAL_CANVAS_ERROR_CODES.INVALID_PAYLOAD,
      message: `Invalid flex direction at ${fieldPath}.direction`,
      status: 400,
    };
  }

  let wrap: FlexWrap | undefined;
  if (raw.wrap !== undefined) {
    if (!isOneOf(raw.wrap, FLEX_WRAP_VALUES)) {
      return {
        ok: false,
        code: VISUAL_CANVAS_ERROR_CODES.INVALID_PAYLOAD,
        message: `Invalid flex wrap at ${fieldPath}.wrap`,
        status: 400,
      };
    }
    wrap = raw.wrap;
  }

  const optionalAlignFields: {
    justifyContent?: CssAlignmentValue;
    alignItems?: CssAlignmentValue;
    alignContent?: CssAlignmentValue;
  } = {};
  for (const key of ["justifyContent", "alignItems", "alignContent"] as const) {
    if (raw[key] !== undefined) {
      if (!isOneOf(raw[key], CSS_ALIGNMENT_VALUES)) {
        return {
          ok: false,
          code: VISUAL_CANVAS_ERROR_CODES.INVALID_PAYLOAD,
          message: `Invalid flex alignment at ${fieldPath}.${key}`,
          status: 400,
        };
      }
      optionalAlignFields[key] = raw[key];
    }
  }

  const optionalCssFields: {
    gap?: string;
    rowGap?: string;
    columnGap?: string;
    basis?: string;
  } = {};
  for (const key of ["gap", "rowGap", "columnGap", "basis"] as const) {
    if (raw[key] !== undefined) {
      const res = validateSafeCssValue(raw[key], `${fieldPath}.${key}`);
      if (!res.ok) {
        return res;
      }
      optionalCssFields[key] = res.value;
    }
  }

  let grow: number | undefined;
  if (raw.grow !== undefined) {
    if (
      typeof raw.grow !== "number" ||
      !Number.isFinite(raw.grow) ||
      raw.grow < 0
    ) {
      return {
        ok: false,
        code: VISUAL_CANVAS_ERROR_CODES.INVALID_PAYLOAD,
        message: `Invalid flex grow at ${fieldPath}.grow`,
        status: 400,
      };
    }
    grow = raw.grow;
  }

  let shrink: number | undefined;
  if (raw.shrink !== undefined) {
    if (
      typeof raw.shrink !== "number" ||
      !Number.isFinite(raw.shrink) ||
      raw.shrink < 0
    ) {
      return {
        ok: false,
        code: VISUAL_CANVAS_ERROR_CODES.INVALID_PAYLOAD,
        message: `Invalid flex shrink at ${fieldPath}.shrink`,
        status: 400,
      };
    }
    shrink = raw.shrink;
  }

  return {
    ok: true,
    value: {
      direction: raw.direction,
      ...(wrap !== undefined ? { wrap } : {}),
      ...optionalAlignFields,
      ...optionalCssFields,
      ...(grow !== undefined ? { grow } : {}),
      ...(shrink !== undefined ? { shrink } : {}),
    },
  };
};

const validateNodeRecursive = (
  raw: unknown,
  fieldPath: string,
  depth: number,
  counter: { count: number }
): ValidationResult<VisualLayoutNode> => {
  if (depth > MAX_TREE_DEPTH) {
    return {
      ok: false,
      code: VISUAL_CANVAS_ERROR_CODES.INVALID_PAYLOAD,
      message: `Layout tree depth exceeds maximum ${MAX_TREE_DEPTH} at ${fieldPath}`,
      status: 400,
    };
  }
  counter.count += 1;
  if (counter.count > MAX_NODES_PER_BATCH) {
    return {
      ok: false,
      code: VISUAL_CANVAS_ERROR_CODES.INVALID_PAYLOAD,
      message: `Total layout nodes exceed maximum ${MAX_NODES_PER_BATCH}`,
      status: 400,
    };
  }

  if (!isPlainRecord(raw)) {
    return {
      ok: false,
      code: VISUAL_CANVAS_ERROR_CODES.INVALID_PAYLOAD,
      message: `Layout node must be an object at ${fieldPath}`,
      status: 400,
    };
  }

  if (typeof raw.id !== "string" || !SAFE_IDENTIFIER_PATTERN.test(raw.id)) {
    return {
      ok: false,
      code: VISUAL_CANVAS_ERROR_CODES.INVALID_PAYLOAD,
      message: `Invalid node id at ${fieldPath}.id`,
      status: 400,
    };
  }

  if (!isOneOf(raw.display, LAYOUT_DISPLAY_MODES)) {
    return {
      ok: false,
      code: VISUAL_CANVAS_ERROR_CODES.INVALID_PAYLOAD,
      message: `Invalid display mode at ${fieldPath}.display`,
      status: 400,
    };
  }

  let selector: string | undefined;
  if (raw.selector !== undefined) {
    if (
      typeof raw.selector !== "string" ||
      !SAFE_SELECTOR_PATTERN.test(raw.selector.trim())
    ) {
      return {
        ok: false,
        code: VISUAL_CANVAS_ERROR_CODES.INVALID_PAYLOAD,
        message: `Invalid CSS selector at ${fieldPath}.selector`,
        status: 400,
      };
    }
    selector = raw.selector.trim();
  }

  let grid: GridLayoutSpec | undefined;
  if (raw.grid !== undefined) {
    const validatedGrid = validateGridSpec(raw.grid, `${fieldPath}.grid`);
    if (!validatedGrid.ok) {
      return validatedGrid;
    }
    grid = validatedGrid.value;
  }

  let flex: FlexLayoutSpec | undefined;
  if (raw.flex !== undefined) {
    const validatedFlex = validateFlexSpec(raw.flex, `${fieldPath}.flex`);
    if (!validatedFlex.ok) {
      return validatedFlex;
    }
    flex = validatedFlex.value;
  }

  let breakpoints: ResponsiveBreakpointOverride[] | undefined;
  if (raw.breakpoints !== undefined) {
    if (
      !Array.isArray(raw.breakpoints) ||
      raw.breakpoints.length > MAX_BREAKPOINTS
    ) {
      return {
        ok: false,
        code: VISUAL_CANVAS_ERROR_CODES.INVALID_PAYLOAD,
        message: `Breakpoints must be an array of at most ${MAX_BREAKPOINTS} entries at ${fieldPath}.breakpoints`,
        status: 400,
      };
    }
    breakpoints = [];
    for (let i = 0; i < raw.breakpoints.length; i += 1) {
      const bp = raw.breakpoints[i];
      if (!isPlainRecord(bp)) {
        return {
          ok: false,
          code: VISUAL_CANVAS_ERROR_CODES.INVALID_PAYLOAD,
          message: `Breakpoint must be an object at ${fieldPath}.breakpoints[${i}]`,
          status: 400,
        };
      }
      if (
        typeof bp.name !== "string" ||
        !SAFE_IDENTIFIER_PATTERN.test(bp.name)
      ) {
        return {
          ok: false,
          code: VISUAL_CANVAS_ERROR_CODES.INVALID_PAYLOAD,
          message: `Invalid breakpoint name at ${fieldPath}.breakpoints[${i}].name`,
          status: 400,
        };
      }
      if (
        typeof bp.minWidthPx !== "number" ||
        !Number.isFinite(bp.minWidthPx) ||
        bp.minWidthPx < 0
      ) {
        return {
          ok: false,
          code: VISUAL_CANVAS_ERROR_CODES.INVALID_PAYLOAD,
          message: `Invalid minWidthPx at ${fieldPath}.breakpoints[${i}].minWidthPx`,
          status: 400,
        };
      }
      let maxWidthPx: number | undefined;
      if (bp.maxWidthPx !== undefined) {
        if (
          typeof bp.maxWidthPx !== "number" ||
          !Number.isFinite(bp.maxWidthPx) ||
          bp.maxWidthPx < bp.minWidthPx
        ) {
          return {
            ok: false,
            code: VISUAL_CANVAS_ERROR_CODES.INVALID_PAYLOAD,
            message: `Invalid maxWidthPx at ${fieldPath}.breakpoints[${i}].maxWidthPx`,
            status: 400,
          };
        }
        maxWidthPx = bp.maxWidthPx;
      }
      let bpGrid: GridLayoutSpec | undefined;
      if (bp.grid !== undefined) {
        const res = validateGridSpec(
          bp.grid,
          `${fieldPath}.breakpoints[${i}].grid`
        );
        if (!res.ok) {
          return res;
        }
        bpGrid = res.value;
      }
      let bpFlex: FlexLayoutSpec | undefined;
      if (bp.flex !== undefined) {
        const res = validateFlexSpec(
          bp.flex,
          `${fieldPath}.breakpoints[${i}].flex`
        );
        if (!res.ok) {
          return res;
        }
        bpFlex = res.value;
      }
      breakpoints.push({
        name: bp.name,
        minWidthPx: bp.minWidthPx,
        ...(maxWidthPx !== undefined ? { maxWidthPx } : {}),
        ...(bpGrid !== undefined ? { grid: bpGrid } : {}),
        ...(bpFlex !== undefined ? { flex: bpFlex } : {}),
      });
    }
  }

  let tokenBindings: DesignTokenBinding[] | undefined;
  if (raw.tokenBindings !== undefined) {
    if (!Array.isArray(raw.tokenBindings) || raw.tokenBindings.length > 64) {
      return {
        ok: false,
        code: VISUAL_CANVAS_ERROR_CODES.INVALID_PAYLOAD,
        message: `Invalid tokenBindings at ${fieldPath}.tokenBindings`,
        status: 400,
      };
    }
    tokenBindings = [];
    for (let i = 0; i < raw.tokenBindings.length; i += 1) {
      const tb = raw.tokenBindings[i];
      if (!isPlainRecord(tb)) {
        return {
          ok: false,
          code: VISUAL_CANVAS_ERROR_CODES.INVALID_PAYLOAD,
          message: `Invalid tokenBinding at ${fieldPath}.tokenBindings[${i}]`,
          status: 400,
        };
      }
      if (
        typeof tb.tokenPath !== "string" ||
        !SAFE_TOKEN_PATH_PATTERN.test(tb.tokenPath)
      ) {
        return {
          ok: false,
          code: VISUAL_CANVAS_ERROR_CODES.INVALID_PAYLOAD,
          message: `Invalid tokenPath at ${fieldPath}.tokenBindings[${i}].tokenPath`,
          status: 400,
        };
      }
      if (
        typeof tb.cssProperty !== "string" ||
        !SAFE_CSS_PROP_PATTERN.test(tb.cssProperty)
      ) {
        return {
          ok: false,
          code: VISUAL_CANVAS_ERROR_CODES.INVALID_PAYLOAD,
          message: `Invalid cssProperty at ${fieldPath}.tokenBindings[${i}].cssProperty`,
          status: 400,
        };
      }
      let fallbackValue: string | undefined;
      if (tb.fallbackValue !== undefined) {
        const fb = validateSafeCssValue(
          tb.fallbackValue,
          `${fieldPath}.tokenBindings[${i}].fallbackValue`
        );
        if (!fb.ok) {
          return fb;
        }
        fallbackValue = fb.value;
      }
      tokenBindings.push({
        tokenPath: tb.tokenPath,
        cssProperty: tb.cssProperty,
        ...(fallbackValue !== undefined ? { fallbackValue } : {}),
      });
    }
  }

  let astTag: AstNodeTag | undefined;
  if (raw.astTag !== undefined) {
    if (!isPlainRecord(raw.astTag)) {
      return {
        ok: false,
        code: VISUAL_CANVAS_ERROR_CODES.INVALID_PAYLOAD,
        message: `Invalid astTag at ${fieldPath}.astTag`,
        status: 400,
      };
    }
    if (
      typeof raw.astTag.astId !== "string" ||
      !SAFE_IDENTIFIER_PATTERN.test(raw.astTag.astId)
    ) {
      return {
        ok: false,
        code: VISUAL_CANVAS_ERROR_CODES.INVALID_PAYLOAD,
        message: `Invalid astTag.astId at ${fieldPath}.astTag.astId`,
        status: 400,
      };
    }
    if (
      typeof raw.astTag.semanticRole !== "string" ||
      !SAFE_IDENTIFIER_PATTERN.test(raw.astTag.semanticRole)
    ) {
      return {
        ok: false,
        code: VISUAL_CANVAS_ERROR_CODES.INVALID_PAYLOAD,
        message: `Invalid astTag.semanticRole at ${fieldPath}.astTag.semanticRole`,
        status: 400,
      };
    }
    astTag = {
      astId: raw.astTag.astId,
      semanticRole: raw.astTag.semanticRole,
      contractVersion: "contracts.ast.tagger.v1",
    };
  }

  let children: VisualLayoutNode[] | undefined;
  if (raw.children !== undefined) {
    if (!Array.isArray(raw.children)) {
      return {
        ok: false,
        code: VISUAL_CANVAS_ERROR_CODES.INVALID_PAYLOAD,
        message: `Node children must be an array at ${fieldPath}.children`,
        status: 400,
      };
    }
    children = [];
    for (let i = 0; i < raw.children.length; i += 1) {
      const child = validateNodeRecursive(
        raw.children[i],
        `${fieldPath}.children[${i}]`,
        depth + 1,
        counter
      );
      if (!child.ok) {
        return child;
      }
      children.push(child.value);
    }
  }

  return {
    ok: true,
    value: {
      id: raw.id,
      display: raw.display,
      ...(selector !== undefined ? { selector } : {}),
      ...(grid !== undefined ? { grid } : {}),
      ...(flex !== undefined ? { flex } : {}),
      ...(breakpoints !== undefined ? { breakpoints } : {}),
      ...(tokenBindings !== undefined ? { tokenBindings } : {}),
      ...(astTag !== undefined ? { astTag } : {}),
      ...(children !== undefined ? { children } : {}),
    },
  };
};

export const validateVisualCanvasRequest = (
  input: unknown,
  headerIdempotencyKey?: string | null
): ValidationResult<VisualCanvasTransformRequest> => {
  if (containsPrototypePollutionKey(input)) {
    return {
      ok: false,
      code: VISUAL_CANVAS_ERROR_CODES.INVALID_PAYLOAD,
      message: "Payload contains forbidden prototype-pollution keys",
      status: 400,
    };
  }

  if (!isPlainRecord(input)) {
    return {
      ok: false,
      code: VISUAL_CANVAS_ERROR_CODES.INVALID_PAYLOAD,
      message: "Request body must be a JSON object",
      status: 400,
    };
  }

  if (
    typeof input.tenantId !== "string" ||
    !SAFE_IDENTIFIER_PATTERN.test(input.tenantId)
  ) {
    return {
      ok: false,
      code: VISUAL_CANVAS_ERROR_CODES.INVALID_PAYLOAD,
      message: "tenantId is required and must be a valid identifier",
      status: 400,
    };
  }

  if (
    typeof input.canvasId !== "string" ||
    !SAFE_IDENTIFIER_PATTERN.test(input.canvasId)
  ) {
    return {
      ok: false,
      code: VISUAL_CANVAS_ERROR_CODES.INVALID_PAYLOAD,
      message: "canvasId is required and must be a valid identifier",
      status: 400,
    };
  }

  const resolvedIdempotencyKey =
    typeof input.idempotencyKey === "string" && input.idempotencyKey.length > 0
      ? input.idempotencyKey
      : (headerIdempotencyKey ?? "");

  if (
    !resolvedIdempotencyKey ||
    !SAFE_IDENTIFIER_PATTERN.test(resolvedIdempotencyKey)
  ) {
    return {
      ok: false,
      code: VISUAL_CANVAS_ERROR_CODES.INVALID_PAYLOAD,
      message:
        "idempotencyKey (body or Idempotency-Key header) is required and must be a valid identifier",
      status: 400,
    };
  }

  if (!Array.isArray(input.nodes) || input.nodes.length === 0) {
    return {
      ok: false,
      code: VISUAL_CANVAS_ERROR_CODES.INVALID_PAYLOAD,
      message: "nodes must be a non-empty array of VisualLayoutNode",
      status: 400,
    };
  }

  const counter = { count: 0 };
  const validatedNodes: VisualLayoutNode[] = [];
  for (let i = 0; i < input.nodes.length; i += 1) {
    const validatedNode = validateNodeRecursive(
      input.nodes[i],
      `nodes[${i}]`,
      1,
      counter
    );
    if (!validatedNode.ok) {
      return validatedNode;
    }
    validatedNodes.push(validatedNode.value);
  }

  let correlationId: string | undefined;
  if (input.correlationId !== undefined) {
    if (
      typeof input.correlationId !== "string" ||
      !SAFE_IDENTIFIER_PATTERN.test(input.correlationId)
    ) {
      return {
        ok: false,
        code: VISUAL_CANVAS_ERROR_CODES.INVALID_PAYLOAD,
        message: "correlationId must be a valid identifier when provided",
        status: 400,
      };
    }
    correlationId = input.correlationId;
  }

  let options: VisualCanvasTransformOptions | undefined;
  if (input.options !== undefined) {
    if (!isPlainRecord(input.options)) {
      return {
        ok: false,
        code: VISUAL_CANVAS_ERROR_CODES.INVALID_PAYLOAD,
        message: "options must be an object when provided",
        status: 400,
      };
    }
    const streamChunkSize = input.options.streamChunkSize;
    if (
      streamChunkSize !== undefined &&
      (typeof streamChunkSize !== "number" ||
        !Number.isInteger(streamChunkSize) ||
        streamChunkSize < 1 ||
        streamChunkSize > 500)
    ) {
      return {
        ok: false,
        code: VISUAL_CANVAS_ERROR_CODES.INVALID_PAYLOAD,
        message: "options.streamChunkSize must be an integer between 1 and 500",
        status: 400,
      };
    }
    options = {
      ...(typeof input.options.minify === "boolean"
        ? { minify: input.options.minify }
        : {}),
      ...(typeof input.options.includeSourceMapComments === "boolean"
        ? { includeSourceMapComments: input.options.includeSourceMapComments }
        : {}),
      ...(typeof input.options.deterministicCache === "boolean"
        ? { deterministicCache: input.options.deterministicCache }
        : {}),
      ...(streamChunkSize !== undefined ? { streamChunkSize } : {}),
    };
  }

  return {
    ok: true,
    value: {
      tenantId: input.tenantId,
      canvasId: input.canvasId,
      idempotencyKey: resolvedIdempotencyKey,
      ...(correlationId !== undefined ? { correlationId } : {}),
      nodes: validatedNodes,
      ...(options !== undefined ? { options } : {}),
    },
  };
};
