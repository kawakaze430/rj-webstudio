import { canonicalStringify, sha256Hex } from "./checksum-state-machine.js";
import {
  COMPLEXITY_BOUNDS,
  isDtcgTokenType,
  isPrototypePollutionKey,
  validateDtcgValueByType,
} from "./w3c_design_token_system_schema.js";
import type {
  AstTagRule,
  DtcgTokenType,
  ResolvedToken,
  TaggedAstNode,
} from "./w3c_design_token_system_schema.js";

export type ExtractedTokenEntry = {
  path: string;
  type: DtcgTokenType;
  rawValue: unknown;
  depth: number;
  description?: string;
  deprecated?: boolean | string;
  extensions?: Record<string, unknown>;
};

export type TokenDag = {
  nodes: string[];
  edges: Record<string, string[]>;
  maxDepth: number;
  topologicalOrder: string[];
};

export type ResolvedTokenGraph = {
  tokens: ResolvedToken[];
  tokenMap: Map<string, ResolvedToken>;
  cssVariables: Record<string, string>;
  cssText: string;
};

export class DagValidationError extends Error {
  readonly code: string;
  readonly path: string;

  constructor(code: string, path: string, message: string) {
    super(message);
    this.name = "DagValidationError";
    this.code = code;
    this.path = path;
  }
}

const EXACT_ALIAS_CAPTURE = /^\{([^{}]+)\}$/;
const EMBEDDED_ALIAS_CAPTURE = /\{([^{}]+)\}/g;
const INVALID_TOKEN_SEGMENT_PATTERN = /[{}.]/;

const compareLex = (a: string, b: string): number => {
  if (a < b) {
    return -1;
  }
  if (a > b) {
    return 1;
  }
  return 0;
};

const isPlainObject = (value: unknown): value is Record<string, unknown> => {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return false;
  }
  const proto = Object.getPrototypeOf(value) as unknown;
  return proto === Object.prototype || proto === null;
};

const inferTokenType = (value: unknown): DtcgTokenType => {
  if (typeof value === "number") {
    return "number";
  }
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (
      /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/.test(
        trimmed
      )
    ) {
      return "color";
    }
    if (/^-?\d+(?:\.\d+)?(?:px|rem|em|%|vh|vw)$/.test(trimmed)) {
      return "dimension";
    }
    if (/^\d+(?:\.\d+)?(?:ms|s)$/.test(trimmed)) {
      return "duration";
    }
    return "string";
  }
  if (
    Array.isArray(value) &&
    value.length === 4 &&
    value.every((item) => typeof item === "number")
  ) {
    return "cubicBezier";
  }
  return "string";
};

const toKebabSegment = (segment: string): string => {
  const kebab = segment
    .trim()
    .replace(/([a-z0-9])([A-Z])/g, "$1-$2")
    .replace(/[^a-zA-Z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .toLowerCase();
  return kebab.length > 0 ? kebab : "token";
};

const buildCssVarName = (tokenPath: string, cssPrefix: string): string => {
  const prefixPart = toKebabSegment(cssPrefix);
  const pathParts = tokenPath.split(".").map(toKebabSegment).join("-");
  return `--${prefixPart}-${pathParts}`;
};

export const extractTokenEntries = (
  tokens: Record<string, unknown>,
  maxDepth: number = COMPLEXITY_BOUNDS.MAX_DEPTH,
  maxNodes: number = COMPLEXITY_BOUNDS.MAX_NODES
): ExtractedTokenEntry[] => {
  const entries: ExtractedTokenEntry[] = [];

  const walkGroup = (
    group: Record<string, unknown>,
    pathSegments: string[],
    inheritedType: DtcgTokenType | undefined,
    depth: number
  ): void => {
    if (depth > maxDepth) {
      throw new DagValidationError(
        "MAX_DEPTH_EXCEEDED",
        pathSegments.join(".") || "$",
        `Token nesting depth ${String(depth)} exceeds maxDepth (${String(maxDepth)}).`
      );
    }

    let currentGroupType = inheritedType;
    if (Object.prototype.hasOwnProperty.call(group, "$type")) {
      const declaredType = group.$type;
      if (!isDtcgTokenType(declaredType)) {
        throw new DagValidationError(
          "INVALID_TOKEN_TYPE",
          pathSegments.join(".") || "$",
          `Unsupported DTCG $type "${String(declaredType)}".`
        );
      }
      currentGroupType = declaredType;
    }

    const keys = Object.getOwnPropertyNames(group).sort(compareLex);

    for (const key of keys) {
      if (isPrototypePollutionKey(key)) {
        throw new DagValidationError(
          "PROTOTYPE_POLLUTION_KEY",
          [...pathSegments, key].join("."),
          `Forbidden key "${key}" detected in token tree.`
        );
      }

      if (key.startsWith("$")) {
        continue;
      }

      if (key.length === 0 || INVALID_TOKEN_SEGMENT_PATTERN.test(key)) {
        throw new DagValidationError(
          "INVALID_TOKEN_KEY",
          [...pathSegments, key].join("."),
          `Token segment "${key}" must not be empty or contain ".", "{", or "}".`
        );
      }

      const nextSegments = [...pathSegments, key];
      const nextPath = nextSegments.join(".");

      if (nextPath.length > COMPLEXITY_BOUNDS.MAX_TOKEN_PATH_LENGTH) {
        throw new DagValidationError(
          "TOKEN_PATH_TOO_LONG",
          nextPath,
          `Token path length (${String(nextPath.length)}) exceeds maximum (${String(COMPLEXITY_BOUNDS.MAX_TOKEN_PATH_LENGTH)}).`
        );
      }

      const child = group[key];
      if (!isPlainObject(child)) {
        throw new DagValidationError(
          "INVALID_TOKEN_NODE",
          nextPath,
          `Token node or group at "${nextPath}" must be a plain object.`
        );
      }

      const isTokenNode = Object.prototype.hasOwnProperty.call(child, "$value");
      if (isTokenNode) {
        for (const propKey of Object.getOwnPropertyNames(child)) {
          if (isPrototypePollutionKey(propKey)) {
            throw new DagValidationError(
              "PROTOTYPE_POLLUTION_KEY",
              `${nextPath}.${propKey}`,
              `Forbidden key "${propKey}" detected in token node "${nextPath}".`
            );
          }
        }

        if (entries.length + 1 > maxNodes) {
          throw new DagValidationError(
            "MAX_NODES_EXCEEDED",
            nextPath,
            `Token count exceeds maxNodes (${String(maxNodes)}).`
          );
        }

        let resolvedType: DtcgTokenType;
        if (Object.prototype.hasOwnProperty.call(child, "$type")) {
          if (!isDtcgTokenType(child.$type)) {
            throw new DagValidationError(
              "INVALID_TOKEN_TYPE",
              nextPath,
              `Unsupported DTCG $type "${String(child.$type)}" at "${nextPath}".`
            );
          }
          resolvedType = child.$type;
        } else if (currentGroupType !== undefined) {
          resolvedType = currentGroupType;
        } else {
          resolvedType = inferTokenType(child.$value);
        }

        const entry: ExtractedTokenEntry = {
          path: nextPath,
          type: resolvedType,
          rawValue: child.$value,
          depth: nextSegments.length,
          ...(typeof child.$description === "string"
            ? { description: child.$description }
            : {}),
          ...(typeof child.$deprecated === "boolean" ||
          typeof child.$deprecated === "string"
            ? { deprecated: child.$deprecated }
            : {}),
          ...(isPlainObject(child.$extensions)
            ? { extensions: child.$extensions }
            : {}),
        };

        entries.push(entry);
      } else {
        walkGroup(child, nextSegments, currentGroupType, depth + 1);
      }
    }
  };

  walkGroup(tokens, [], undefined, 0);
  entries.sort((a, b) => compareLex(a.path, b.path));
  return entries;
};

export const extractAliasReferences = (value: unknown): string[] => {
  const refs = new Set<string>();

  const collect = (current: unknown): void => {
    if (typeof current === "string") {
      const exactMatch = EXACT_ALIAS_CAPTURE.exec(current.trim());
      if (exactMatch !== null && exactMatch[1] !== undefined) {
        const target = exactMatch[1].trim();
        if (target.length > 0) {
          refs.add(target);
        }
        return;
      }
      EMBEDDED_ALIAS_CAPTURE.lastIndex = 0;
      let match = EMBEDDED_ALIAS_CAPTURE.exec(current);
      while (match !== null) {
        if (match[1] !== undefined) {
          const target = match[1].trim();
          if (target.length > 0) {
            refs.add(target);
          }
        }
        match = EMBEDDED_ALIAS_CAPTURE.exec(current);
      }
      return;
    }

    if (Array.isArray(current)) {
      for (const item of current) {
        collect(item);
      }
      return;
    }

    if (isPlainObject(current)) {
      const keys = Object.keys(current).sort(compareLex);
      for (const key of keys) {
        collect(current[key]);
      }
    }
  };

  collect(value);
  return Array.from(refs).sort(compareLex);
};

export const buildAndValidateDag = (
  entries: readonly ExtractedTokenEntry[],
  maxAliasHops: number = COMPLEXITY_BOUNDS.MAX_ALIAS_HOPS
): TokenDag => {
  const nodes = entries.map((e) => e.path).sort(compareLex);
  const nodeSet = new Set<string>(nodes);
  const edges: Record<string, string[]> = {};
  const dependents = new Map<string, string[]>();
  const inDegree = new Map<string, number>();

  for (const node of nodes) {
    edges[node] = [];
    dependents.set(node, []);
    inDegree.set(node, 0);
  }

  for (const entry of entries) {
    const refs = extractAliasReferences(entry.rawValue);
    for (const target of refs) {
      if (!nodeSet.has(target)) {
        throw new DagValidationError(
          "MISSING_ALIAS_TARGET",
          entry.path,
          `Token "${entry.path}" references missing alias target "{${target}}".`
        );
      }
      if (target === entry.path) {
        throw new DagValidationError(
          "CYCLE_DETECTED",
          entry.path,
          `Self-referential alias cycle detected at "${entry.path}".`
        );
      }
    }
    edges[entry.path] = refs;
    inDegree.set(entry.path, refs.length);
    for (const target of refs) {
      const depList = dependents.get(target);
      if (depList !== undefined) {
        depList.push(entry.path);
      }
    }
  }

  for (const [, depList] of dependents) {
    depList.sort(compareLex);
  }

  // Deterministic 3-color DFS cycle detection (0 = unvisited, 1 = visiting, 2 = visited)
  const color = new Map<string, number>();
  const stack: string[] = [];

  const dfs = (node: string): void => {
    color.set(node, 1);
    stack.push(node);
    const deps = edges[node] ?? [];
    for (const dep of deps) {
      const depColor = color.get(dep) ?? 0;
      if (depColor === 1) {
        const cycleStart = stack.indexOf(dep);
        const cyclePath = [...stack.slice(cycleStart), dep].join(" -> ");
        throw new DagValidationError(
          "CYCLE_DETECTED",
          node,
          `Circular token alias dependency detected: ${cyclePath}.`
        );
      }
      if (depColor === 0) {
        dfs(dep);
      }
    }
    stack.pop();
    color.set(node, 2);
  };

  for (const node of nodes) {
    if ((color.get(node) ?? 0) === 0) {
      dfs(node);
    }
  }

  // Kahn's topological sort with deterministic lexicographical min-queue
  const queue: string[] = [];
  for (const node of nodes) {
    if ((inDegree.get(node) ?? 0) === 0) {
      queue.push(node);
    }
  }
  queue.sort(compareLex);

  const topologicalOrder: string[] = [];
  while (queue.length > 0) {
    const current = queue.shift();
    if (current === undefined) {
      break;
    }
    topologicalOrder.push(current);

    const nextNodes = dependents.get(current) ?? [];
    for (const nextNode of nextNodes) {
      const updatedDegree = (inDegree.get(nextNode) ?? 0) - 1;
      inDegree.set(nextNode, updatedDegree);
      if (updatedDegree === 0) {
        queue.push(nextNode);
        queue.sort(compareLex);
      }
    }
  }

  if (topologicalOrder.length !== nodes.length) {
    throw new DagValidationError(
      "CYCLE_DETECTED",
      "$",
      "Circular dependency detected during topological sort."
    );
  }

  const hopDepth = new Map<string, number>();
  let maxDepth = 0;

  for (const node of topologicalOrder) {
    const deps = edges[node] ?? [];
    let currentDepth = 0;
    for (const dep of deps) {
      const depDepth = hopDepth.get(dep) ?? 0;
      if (depDepth + 1 > currentDepth) {
        currentDepth = depDepth + 1;
      }
    }
    if (currentDepth > maxAliasHops) {
      throw new DagValidationError(
        "MAX_ALIAS_HOPS_EXCEEDED",
        node,
        `Token "${node}" exceeds MAX_ALIAS_HOPS (${String(maxAliasHops)}) with ${String(currentDepth)} hops.`
      );
    }
    hopDepth.set(node, currentDepth);
    if (currentDepth > maxDepth) {
      maxDepth = currentDepth;
    }
  }

  return {
    nodes,
    edges,
    maxDepth,
    topologicalOrder,
  };
};

const formatDimensionLike = (value: unknown): string => {
  if (typeof value === "string") {
    return value.trim();
  }
  if (
    isPlainObject(value) &&
    typeof value.value === "number" &&
    typeof value.unit === "string"
  ) {
    return `${String(value.value)}${value.unit}`;
  }
  return String(value);
};

const formatColorValue = (value: unknown): string => {
  if (typeof value === "string") {
    return value.trim();
  }
  if (isPlainObject(value)) {
    if (typeof value.hex === "string" && value.hex.trim().length > 0) {
      return value.hex.trim();
    }
    if (
      typeof value.colorSpace === "string" &&
      Array.isArray(value.components)
    ) {
      const comps = value.components.map((c) => String(c)).join(" ");
      if (typeof value.alpha === "number" && value.alpha < 1) {
        return `color(${value.colorSpace} ${comps} / ${String(value.alpha)})`;
      }
      return `color(${value.colorSpace} ${comps})`;
    }
  }
  return String(value);
};

const formatSingleShadow = (value: Record<string, unknown>): string => {
  const parts: string[] = [];
  if (value.inset === true) {
    parts.push("inset");
  }
  parts.push(formatDimensionLike(value.offsetX));
  parts.push(formatDimensionLike(value.offsetY));
  parts.push(formatDimensionLike(value.blur));
  if (value.spread !== undefined) {
    parts.push(formatDimensionLike(value.spread));
  }
  parts.push(formatColorValue(value.color));
  return parts.join(" ");
};

const formatCssValue = (type: DtcgTokenType, value: unknown): string => {
  switch (type) {
    case "color": {
      return formatColorValue(value);
    }
    case "dimension":
    case "duration": {
      return formatDimensionLike(value);
    }
    case "fontFamily": {
      if (Array.isArray(value)) {
        return value
          .map((family) => {
            const name = String(family).trim();
            return /\s/.test(name) ? `"${name}"` : name;
          })
          .join(", ");
      }
      return String(value).trim();
    }
    case "cubicBezier": {
      if (Array.isArray(value) && value.length === 4) {
        return `cubic-bezier(${value.map((n) => String(n)).join(", ")})`;
      }
      return String(value);
    }
    case "border": {
      if (isPlainObject(value)) {
        const width = formatDimensionLike(value.width);
        const style = typeof value.style === "string" ? value.style : "solid";
        const color = formatColorValue(value.color);
        return `${width} ${style} ${color}`;
      }
      return String(value);
    }
    case "transition": {
      if (isPlainObject(value)) {
        const duration = formatDimensionLike(value.duration);
        const timing = formatCssValue("cubicBezier", value.timingFunction);
        if (value.delay !== undefined) {
          return `${duration} ${timing} ${formatDimensionLike(value.delay)}`;
        }
        return `${duration} ${timing}`;
      }
      return String(value);
    }
    case "shadow": {
      if (Array.isArray(value)) {
        return value
          .filter((item): item is Record<string, unknown> =>
            isPlainObject(item)
          )
          .map(formatSingleShadow)
          .join(", ");
      }
      if (isPlainObject(value)) {
        return formatSingleShadow(value);
      }
      return String(value);
    }
    case "gradient": {
      if (Array.isArray(value)) {
        const stops = value
          .filter((item): item is Record<string, unknown> =>
            isPlainObject(item)
          )
          .map((stop) => {
            const pct =
              typeof stop.position === "number"
                ? `${String(Math.round(stop.position * 10000) / 100)}%`
                : "0%";
            return `${formatColorValue(stop.color)} ${pct}`;
          });
        return `linear-gradient(${stops.join(", ")})`;
      }
      return String(value);
    }
    case "typography": {
      if (isPlainObject(value)) {
        const weight =
          value.fontWeight !== undefined ? `${String(value.fontWeight)} ` : "";
        const size = formatDimensionLike(value.fontSize);
        const lineHeight =
          value.lineHeight !== undefined
            ? `/${formatDimensionLike(value.lineHeight)}`
            : "";
        const family = formatCssValue("fontFamily", value.fontFamily);
        return `${weight}${size}${lineHeight} ${family}`.trim();
      }
      return String(value);
    }
    case "strokeStyle": {
      if (typeof value === "string") {
        return value.trim();
      }
      return canonicalStringify(value);
    }
    case "fontWeight":
    case "number":
    case "string": {
      return String(value);
    }
  }
};

const normalizeResolvedValue = (
  value: unknown
): string | number | boolean | Record<string, unknown> | unknown[] => {
  if (
    typeof value === "string" ||
    typeof value === "number" ||
    typeof value === "boolean" ||
    Array.isArray(value) ||
    isPlainObject(value)
  ) {
    return value;
  }
  return String(value);
};

export const resolveTokenGraph = (
  entries: readonly ExtractedTokenEntry[],
  dag: TokenDag,
  cssPrefix = "dt"
): ResolvedTokenGraph => {
  const entryMap = new Map<string, ExtractedTokenEntry>();
  for (const entry of entries) {
    entryMap.set(entry.path, entry);
  }

  const tokenMap = new Map<string, ResolvedToken>();

  const resolveValueRecursive = (
    value: unknown,
    chainCollector: Set<string>
  ): unknown => {
    if (typeof value === "string") {
      const exactMatch = EXACT_ALIAS_CAPTURE.exec(value.trim());
      if (exactMatch !== null && exactMatch[1] !== undefined) {
        const targetPath = exactMatch[1].trim();
        const targetToken = tokenMap.get(targetPath);
        if (targetToken === undefined) {
          throw new DagValidationError(
            "MISSING_ALIAS_TARGET",
            targetPath,
            `Unable to resolve alias target "{${targetPath}}".`
          );
        }
        chainCollector.add(targetPath);
        for (const upstream of targetToken.aliasChain) {
          chainCollector.add(upstream);
        }
        return targetToken.resolvedValue;
      }

      EMBEDDED_ALIAS_CAPTURE.lastIndex = 0;
      if (EMBEDDED_ALIAS_CAPTURE.test(value)) {
        EMBEDDED_ALIAS_CAPTURE.lastIndex = 0;
        return value.replace(
          EMBEDDED_ALIAS_CAPTURE,
          (_full, rawRef: string) => {
            const targetPath = rawRef.trim();
            const targetToken = tokenMap.get(targetPath);
            if (targetToken === undefined) {
              throw new DagValidationError(
                "MISSING_ALIAS_TARGET",
                targetPath,
                `Unable to resolve embedded alias "{${targetPath}}".`
              );
            }
            chainCollector.add(targetPath);
            for (const upstream of targetToken.aliasChain) {
              chainCollector.add(upstream);
            }
            return formatCssValue(targetToken.type, targetToken.resolvedValue);
          }
        );
      }

      return value;
    }

    if (Array.isArray(value)) {
      return value.map((item) => resolveValueRecursive(item, chainCollector));
    }

    if (isPlainObject(value)) {
      const resolvedObj: Record<string, unknown> = {};
      const keys = Object.keys(value).sort(compareLex);
      for (const key of keys) {
        resolvedObj[key] = resolveValueRecursive(value[key], chainCollector);
      }
      return resolvedObj;
    }

    return value;
  };

  for (const nodePath of dag.topologicalOrder) {
    const entry = entryMap.get(nodePath);
    if (entry === undefined) {
      continue;
    }

    const chainCollector = new Set<string>();
    const resolved = resolveValueRecursive(entry.rawValue, chainCollector);
    const validationErr = validateDtcgValueByType(entry.type, resolved);
    if (validationErr !== null) {
      throw new DagValidationError(
        "INVALID_TOKEN_VALUE",
        entry.path,
        `Resolved value for "${entry.path}" (${entry.type}) is invalid: ${validationErr}`
      );
    }

    const resolvedToken: ResolvedToken = {
      path: entry.path,
      cssVar: buildCssVarName(entry.path, cssPrefix),
      type: entry.type,
      rawValue: entry.rawValue,
      resolvedValue: normalizeResolvedValue(resolved),
      aliasChain: Array.from(chainCollector).sort(compareLex),
      depth: entry.depth,
      ...(entry.description !== undefined
        ? { description: entry.description }
        : {}),
      ...(entry.deprecated !== undefined
        ? { deprecated: entry.deprecated }
        : {}),
    };

    tokenMap.set(entry.path, resolvedToken);
  }

  const tokens = Array.from(tokenMap.values()).sort((a, b) =>
    compareLex(a.path, b.path)
  );

  const cssEntries = tokens
    .map((token) => ({
      cssVar: token.cssVar,
      cssValue: formatCssValue(token.type, token.resolvedValue),
    }))
    .sort((a, b) => compareLex(a.cssVar, b.cssVar));

  const cssVariables: Record<string, string> = {};
  const cssLines: string[] = [];
  for (const item of cssEntries) {
    cssVariables[item.cssVar] = item.cssValue;
    cssLines.push(`  ${item.cssVar}: ${item.cssValue};`);
  }

  const cssText =
    cssLines.length > 0 ? `:root {\n${cssLines.join("\n")}\n}\n` : ":root {}\n";

  return {
    tokens,
    tokenMap,
    cssVariables,
    cssText,
  };
};

export const compileAstTags = (
  astRules: readonly AstTagRule[],
  resolvedTokensMap: ReadonlyMap<string, ResolvedToken>
): TaggedAstNode[] => {
  const sortedRules = [...astRules].sort((a, b) => {
    const priorityA = a.priority ?? 0;
    const priorityB = b.priority ?? 0;
    if (priorityB !== priorityA) {
      return priorityB - priorityA;
    }
    const selectorCmp = compareLex(a.selector, b.selector);
    if (selectorCmp !== 0) {
      return selectorCmp;
    }
    return compareLex(a.tag, b.tag);
  });

  const taggedNodes: TaggedAstNode[] = [];

  for (const rule of sortedRules) {
    const priority = rule.priority ?? 0;
    const bindingKeys = Object.keys(rule.tokenBindings).sort(compareLex);
    const resolvedBindings: Record<
      string,
      { tokenPath: string; cssVar: string; value: unknown }
    > = {};

    for (const propName of bindingKeys) {
      if (isPrototypePollutionKey(propName)) {
        throw new DagValidationError(
          "PROTOTYPE_POLLUTION_KEY",
          `${rule.selector}.${propName}`,
          `Forbidden binding key "${propName}" in AST tag rule "${rule.tag}".`
        );
      }
      const tokenPath = rule.tokenBindings[propName];
      if (tokenPath === undefined) {
        continue;
      }
      const resolvedToken = resolvedTokensMap.get(tokenPath);
      if (resolvedToken === undefined) {
        throw new DagValidationError(
          "MISSING_AST_TOKEN_BINDING",
          `${rule.selector}.${propName}`,
          `AST tag rule "${rule.tag}" references unknown token "${tokenPath}".`
        );
      }
      resolvedBindings[propName] = {
        tokenPath: resolvedToken.path,
        cssVar: resolvedToken.cssVar,
        value: resolvedToken.resolvedValue,
      };
    }

    const deterministicHash = sha256Hex(
      canonicalStringify({
        selector: rule.selector,
        tag: rule.tag,
        priority,
        resolvedBindings,
      })
    );

    taggedNodes.push({
      id: `ast_${deterministicHash.slice(0, 16)}`,
      selector: rule.selector,
      tag: rule.tag,
      priority,
      resolvedBindings,
      deterministicHash,
    });
  }

  return taggedNodes;
};
