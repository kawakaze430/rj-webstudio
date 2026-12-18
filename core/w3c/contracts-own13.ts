import {
  AST_TAGGER_CONTRACT_ID,
  COMPLEXITY_BOUNDS,
  DTCG_CONTRACT_ID,
  DTCG_TOKEN_TYPES,
  FEATURE_ID,
  OWNER_ID,
  STATE_MACHINE_STATUSES,
  W3C_EVENT_TYPE,
} from "./w3c_design_token_system_schema";
import type { AstTagRule } from "./w3c_design_token_system_schema";

export interface SemVerParts {
  readonly major: number;
  readonly minor: number;
  readonly patch: number;
}

export interface SemVerCompatibilityResult {
  readonly compatible: boolean;
  readonly reason: string;
}

export interface DependencyValidationResult {
  readonly clean: boolean;
  readonly violations: string[];
}

export interface ContractDescriptor {
  readonly contractId: string;
  readonly owner: typeof OWNER_ID;
  readonly featureId: typeof FEATURE_ID;
  readonly version: string;
  readonly major: number;
  readonly minor: number;
  readonly patch: number;
  readonly freezeWindow: string;
  readonly requiredFields: readonly string[];
  readonly optionalFields: readonly string[];
  readonly jsonSchema: Readonly<Record<string, unknown>>;
}

export const OWN13_GOVERNANCE_MANIFEST = {
  owner: "OWN-13",
  featureId: "R05-F01",
  ownershipClass: "CANONICAL-OWNER",
  domain: "R05",
  freezeWindow: "Q2-27",
  allowedExternalDependencies: [] as const,
  contracts: [
    "contracts.design.tokens.dtcg.v1",
    "contracts.ast.tagger.v1",
  ] as const,
} as const;

export const DTCG_V1_CONTRACT_DESCRIPTOR: ContractDescriptor = {
  contractId: DTCG_CONTRACT_ID,
  owner: OWNER_ID,
  featureId: FEATURE_ID,
  version: "1.0.0",
  major: 1,
  minor: 0,
  patch: 0,
  freezeWindow: OWN13_GOVERNANCE_MANIFEST.freezeWindow,
  requiredFields: ["$value", "$type"] as const,
  optionalFields: ["$description", "$extensions", "$deprecated"] as const,
  jsonSchema: {
    $schema: "https://json-schema.org/draft/2020-12/schema",
    $id: `https://rj-webstudio.atelier.dev/schemas/${DTCG_CONTRACT_ID}/1.0.0.json`,
    title: "W3C DTCG Design Tokens Contract v1",
    description:
      "Canonical W3C Design Tokens Community Group (DTCG) v1 token tree and compilation contract owned by OWN-13 (R05-F01).",
    type: "object",
    additionalProperties: {
      $ref: "#/$defs/tokenOrGroup",
    },
    $defs: {
      tokenType: {
        type: "string",
        enum: [...DTCG_TOKEN_TYPES],
      },
      tokenLeaf: {
        type: "object",
        required: ["$value", "$type"],
        properties: {
          $value: {
            description:
              "Typed W3C DTCG token value or alias reference in {group.token} syntax.",
          },
          $type: {
            $ref: "#/$defs/tokenType",
          },
          $description: {
            type: "string",
          },
          $deprecated: {
            oneOf: [{ type: "boolean" }, { type: "string" }],
          },
          $extensions: {
            type: "object",
            additionalProperties: true,
          },
        },
        additionalProperties: false,
      },
      tokenGroup: {
        type: "object",
        properties: {
          $type: {
            $ref: "#/$defs/tokenType",
          },
          $description: {
            type: "string",
          },
          $extensions: {
            type: "object",
            additionalProperties: true,
          },
        },
        additionalProperties: {
          $ref: "#/$defs/tokenOrGroup",
        },
      },
      tokenOrGroup: {
        oneOf: [{ $ref: "#/$defs/tokenLeaf" }, { $ref: "#/$defs/tokenGroup" }],
      },
      stateMachineStatus: {
        type: "string",
        enum: [...STATE_MACHINE_STATUSES],
      },
      complexityBounds: {
        type: "object",
        properties: {
          MAX_DEPTH: { type: "integer", const: COMPLEXITY_BOUNDS.MAX_DEPTH },
          MAX_NODES: { type: "integer", const: COMPLEXITY_BOUNDS.MAX_NODES },
          MAX_ALIAS_HOPS: {
            type: "integer",
            const: COMPLEXITY_BOUNDS.MAX_ALIAS_HOPS,
          },
          MAX_PAYLOAD_BYTES: {
            type: "integer",
            const: COMPLEXITY_BOUNDS.MAX_PAYLOAD_BYTES,
          },
          MAX_TOKEN_PATH_LENGTH: {
            type: "integer",
            const: COMPLEXITY_BOUNDS.MAX_TOKEN_PATH_LENGTH,
          },
        },
      },
    },
    "x-owner": OWNER_ID,
    "x-feature-id": FEATURE_ID,
    "x-event-type": W3C_EVENT_TYPE,
  },
};

export const AST_TAGGER_V1_CONTRACT_DESCRIPTOR: ContractDescriptor = {
  contractId: AST_TAGGER_CONTRACT_ID,
  owner: OWNER_ID,
  featureId: FEATURE_ID,
  version: "1.0.0",
  major: 1,
  minor: 0,
  patch: 0,
  freezeWindow: OWN13_GOVERNANCE_MANIFEST.freezeWindow,
  requiredFields: ["selector", "tag", "tokenBindings"] as const,
  optionalFields: ["priority"] as const,
  jsonSchema: {
    $schema: "https://json-schema.org/draft/2020-12/schema",
    $id: `https://rj-webstudio.atelier.dev/schemas/${AST_TAGGER_CONTRACT_ID}/1.0.0.json`,
    title: "W3C AST Tagger Contract v1",
    description:
      "Deterministic AST tagging rule and tagged AST node contract linking resolved W3C design tokens to builder AST nodes.",
    type: "object",
    required: ["rules"],
    properties: {
      rules: {
        type: "array",
        items: {
          $ref: "#/$defs/astTagRule",
        },
      },
      astTags: {
        type: "array",
        items: {
          $ref: "#/$defs/taggedAstNode",
        },
      },
    },
    $defs: {
      astTagRule: {
        type: "object",
        required: ["selector", "tag", "tokenBindings"],
        properties: {
          selector: {
            type: "string",
            minLength: 1,
            description: "Target AST node selector or component path.",
          },
          tag: {
            type: "string",
            minLength: 1,
            description: "Deterministic semantic AST tag identifier.",
          },
          tokenBindings: {
            type: "object",
            additionalProperties: { type: "string" },
            description:
              "Map of CSS/AST property names to dot-delimited W3C token paths.",
          },
          priority: {
            type: "integer",
            minimum: 0,
          },
        },
        additionalProperties: false,
      },
      taggedAstNode: {
        type: "object",
        required: [
          "id",
          "selector",
          "tag",
          "priority",
          "resolvedBindings",
          "deterministicHash",
        ],
        properties: {
          id: { type: "string" },
          selector: { type: "string" },
          tag: { type: "string" },
          priority: { type: "integer" },
          resolvedBindings: {
            type: "object",
            additionalProperties: {
              type: "object",
              required: ["tokenPath", "cssVar", "value"],
              properties: {
                tokenPath: { type: "string" },
                cssVar: { type: "string" },
                value: {},
              },
            },
          },
          deterministicHash: { type: "string" },
        },
        additionalProperties: false,
      },
    },
    "x-owner": OWNER_ID,
    "x-feature-id": FEATURE_ID,
    "x-event-type": W3C_EVENT_TYPE,
  },
};

const SEMVER_PATTERN = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;

export const parseSemVer = (version: string): SemVerParts | null => {
  const match = SEMVER_PATTERN.exec(version.trim());
  if (!match) {
    return null;
  }
  const majorRaw = match[1];
  const minorRaw = match[2];
  const patchRaw = match[3];
  if (
    majorRaw === undefined ||
    minorRaw === undefined ||
    patchRaw === undefined
  ) {
    return null;
  }
  return {
    major: parseInt(majorRaw, 10),
    minor: parseInt(minorRaw, 10),
    patch: parseInt(patchRaw, 10),
  };
};

export const checkSemVerCompatibility = (
  consumerVersion: string,
  providerVersion: string
): SemVerCompatibilityResult => {
  const consumer = parseSemVer(consumerVersion);
  if (!consumer) {
    return {
      compatible: false,
      reason: `Invalid consumer SemVer string: "${consumerVersion}"`,
    };
  }
  const provider = parseSemVer(providerVersion);
  if (!provider) {
    return {
      compatible: false,
      reason: `Invalid provider SemVer string: "${providerVersion}"`,
    };
  }
  if (consumer.major !== provider.major) {
    return {
      compatible: false,
      reason: `Breaking major version mismatch: consumer ${consumerVersion} requires major ${consumer.major}, provider serves major ${provider.major}`,
    };
  }
  if (consumer.minor > provider.minor) {
    return {
      compatible: false,
      reason: `Incompatible minor version: consumer ${consumerVersion} requires minor >= ${consumer.minor}, provider serves ${providerVersion}`,
    };
  }
  return {
    compatible: true,
    reason: `Compatible under SemVer 2.0: consumer ${consumerVersion} is satisfied by provider ${providerVersion}`,
  };
};

export const validateOwn13Dependencies = (
  importedSpecifiers: readonly string[]
): DependencyValidationResult => {
  const violations: string[] = [];
  for (const specifier of importedSpecifiers) {
    const trimmed = specifier.trim();
    const isNodeBuiltin = trimmed.startsWith("node:");
    const isRelative =
      trimmed.startsWith("./") ||
      trimmed.startsWith("../") ||
      trimmed === "." ||
      trimmed === "..";
    if (!isNodeBuiltin && !isRelative) {
      violations.push(specifier);
    }
  }
  return {
    clean: violations.length === 0,
    violations,
  };
};

const VALID_AST_TAGGER_RULES: readonly AstTagRule[] = [
  {
    selector: "Button[variant='primary']",
    tag: "w3c.token.button.primary",
    tokenBindings: {
      "background-color": "component.button.primary.background",
      color: "component.button.primary.foreground",
      "padding-inline": "component.button.primary.paddingInline",
    },
    priority: 10,
  },
  {
    selector: "Button[variant='cta']",
    tag: "w3c.token.button.cta",
    tokenBindings: {
      "background-color": "component.button.cta.background",
    },
    priority: 20,
  },
  {
    selector: "Typography[role='body']",
    tag: "w3c.token.text.body",
    tokenBindings: {
      color: "semantic.text.default",
    },
    priority: 5,
  },
];

export const CONTRACT_TEST_FIXTURES = {
  valid: {
    minimalColorTree: {
      color: {
        brand: {
          primary: {
            $type: "color",
            $value: "#1d4ed8",
            $description: "Primary brand blue",
          },
          surface: {
            $type: "color",
            $value: "#ffffff",
            $description: "Default page surface",
          },
        },
      },
    },
    comprehensiveDtcgTree: {
      primitive: {
        color: {
          blue600: {
            $type: "color",
            $value: "#2563eb",
            $description: "Core interactive blue",
          },
          blue700: {
            $type: "color",
            $value: "#1d4ed8",
            $description: "Hover interactive blue",
          },
          slate900: {
            $type: "color",
            $value: "#0f172a",
            $description: "Primary ink color",
          },
          white: {
            $type: "color",
            $value: "#ffffff",
          },
        },
        space: {
          xs: { $type: "dimension", $value: "4px" },
          sm: { $type: "dimension", $value: "8px" },
          md: { $type: "dimension", $value: "16px" },
          lg: { $type: "dimension", $value: "24px" },
        },
        typography: {
          sansFamily: {
            $type: "fontFamily",
            $value: ["Inter", "system-ui", "sans-serif"],
          },
          weightBold: {
            $type: "fontWeight",
            $value: 700,
          },
          bodySize: {
            $type: "dimension",
            $value: "16px",
          },
          bodyLineHeight: {
            $type: "number",
            $value: 1.5,
          },
        },
        motion: {
          fast: {
            $type: "duration",
            $value: "150ms",
          },
          standardCurve: {
            $type: "cubicBezier",
            $value: [0.2, 0, 0, 1],
          },
        },
      },
      semantic: {
        action: {
          primaryBackground: {
            $type: "color",
            $value: "{primitive.color.blue600}",
            $description: "Single-hop alias to core blue",
          },
          primaryHoverBackground: {
            $type: "color",
            $value: "{primitive.color.blue700}",
          },
          primaryForeground: {
            $type: "color",
            $value: "{primitive.color.white}",
          },
        },
        text: {
          default: {
            $type: "color",
            $value: "{primitive.color.slate900}",
          },
        },
        spacing: {
          controlPaddingX: {
            $type: "dimension",
            $value: "{primitive.space.md}",
          },
          controlPaddingY: {
            $type: "dimension",
            $value: "{primitive.space.sm}",
          },
        },
        typography: {
          body: {
            $type: "typography",
            $value: {
              fontFamily: "{primitive.typography.sansFamily}",
              fontSize: "{primitive.typography.bodySize}",
              fontWeight: "{primitive.typography.weightBold}",
              lineHeight: 1.5,
            },
          },
        },
      },
      component: {
        button: {
          primary: {
            background: {
              $type: "color",
              $value: "{semantic.action.primaryBackground}",
              $description: "Two-hop alias chain to primitive.color.blue600",
            },
            foreground: {
              $type: "color",
              $value: "{semantic.action.primaryForeground}",
            },
            paddingInline: {
              $type: "dimension",
              $value: "{semantic.spacing.controlPaddingX}",
            },
          },
          cta: {
            background: {
              $type: "color",
              $value: "{component.button.primary.background}",
              $description: "Three-hop alias chain to primitive.color.blue600",
            },
          },
        },
      },
    },
    astTaggerRules: VALID_AST_TAGGER_RULES,
    semverCompatiblePairs: [
      { consumer: "1.0.0", provider: "1.0.0" },
      { consumer: "1.0.0", provider: "1.0.4" },
      { consumer: "1.1.0", provider: "1.3.0" },
    ] as const,
  },
  invalid: {
    circularAliasTree: {
      color: {
        alpha: {
          $type: "color",
          $value: "{color.beta}",
        },
        beta: {
          $type: "color",
          $value: "{color.alpha}",
        },
      },
    },
    missingAliasTree: {
      color: {
        broken: {
          $type: "color",
          $value: "{color.doesNotExist}",
        },
      },
    },
    invalidTypeValueTree: {
      color: {
        malformed: {
          $type: "color",
          $value: 987654,
        },
      },
      spacing: {
        malformedDimension: {
          $type: "dimension",
          $value: "not-a-dimension",
        },
      },
    },
    prototypePollutionJson:
      '{"__proto__":{"$type":"color","$value":"#000000"},"constructor":{"$type":"color","$value":"#ffffff"}}',
    prototypePollutionTree: {
      constructor: {
        $type: "color",
        $value: "#000000",
      },
      prototype: {
        $type: "color",
        $value: "#ffffff",
      },
    },
    semverBreakingPairs: [
      { consumer: "2.0.0", provider: "1.0.0" },
      { consumer: "1.0.0", provider: "2.0.0" },
      { consumer: "1.2.0", provider: "1.1.9" },
      { consumer: "v1.0.0", provider: "1.0.0" },
      { consumer: "1.0", provider: "1.0.0" },
    ] as const,
  },
} as const;
