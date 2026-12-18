import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  W3cSdkError,
  createW3cDesignTokenClient,
  parseSseChunk,
} from "../client-sdk";
import {
  DagValidationError,
  buildAndValidateDag,
  compileAstTags,
  extractTokenEntries,
  resolveTokenGraph,
} from "../compiler-dag";
import {
  MAX_REQUEST_BODY_BYTES,
  W3C_API_BASE_PATH,
  W3C_HEALTH_PATH,
  handleW3cHttpRequest,
  startW3cHttpServer,
} from "../http-sse-server";
import * as w3cIndex from "../index";
import {
  FileBackedStateRepository,
  InMemoryStateRepository,
  PrismaStateRepository,
  STATE_ENTITY_NAME,
} from "../state-repository";
import type { PrismaStateDelegate, PrismaStateRow } from "../state-repository";
import {
  createDefaultW3cAdapter,
  createW3cTrpcProcedures,
} from "../trpc-bridge";
import { W3cAdapterError } from "../w3c_design_token_system_adapter";
import type { AuthContext } from "../w3c_design_token_system_adapter";
import {
  COMPLEXITY_BOUNDS,
  W3C_EVENT_TYPE,
  validateCompileTokensRequest,
  validateDtcgValueByType,
} from "../w3c_design_token_system_schema";
import type { PersistedStateRecord } from "../w3c_design_token_system_schema";

const makePersistedRecord = (
  overrides?: Partial<PersistedStateRecord>
): PersistedStateRecord => {
  return {
    id: overrides?.id ?? "w3c_rec_0001",
    tenant_id: overrides?.tenant_id ?? "tenant-repo",
    idempotency_key: overrides?.idempotency_key ?? "idem-repo-0001",
    status: overrides?.status ?? "COMPLETED",
    payload_json: overrides?.payload_json ?? "{}",
    audit_checksum: overrides?.audit_checksum ?? "a".repeat(64),
    created_at: overrides?.created_at ?? "2026-12-15T10:00:00.000Z",
    updated_at: overrides?.updated_at ?? "2026-12-15T10:00:00.000Z",
  };
};

const createInMemoryPrismaDelegate = (options?: {
  shouldThrow?: boolean;
  useDateTimestamps?: boolean;
}): PrismaStateDelegate => {
  const rows: PrismaStateRow[] = [];

  const maybeThrow = (): void => {
    if (options?.shouldThrow === true) {
      throw new Error("Simulated Prisma connection failure");
    }
  };

  return {
    findUnique: async (args) => {
      maybeThrow();
      if (args.where.tenant_id_idempotency_key !== undefined) {
        const { tenant_id, idempotency_key } =
          args.where.tenant_id_idempotency_key;
        return (
          rows.find(
            (r) =>
              r.tenant_id === tenant_id && r.idempotency_key === idempotency_key
          ) ?? null
        );
      }
      if (args.where.id !== undefined) {
        return rows.find((r) => r.id === args.where.id) ?? null;
      }
      return null;
    },
    findFirst: async (args) => {
      maybeThrow();
      return (
        rows.find((r) => {
          if (r.tenant_id !== args.where.tenant_id) {
            return false;
          }
          if (args.where.id !== undefined && r.id !== args.where.id) {
            return false;
          }
          if (
            args.where.idempotency_key !== undefined &&
            r.idempotency_key !== args.where.idempotency_key
          ) {
            return false;
          }
          return true;
        }) ?? null
      );
    },
    findMany: async (args) => {
      maybeThrow();
      const filtered = rows.filter((r) => r.tenant_id === args.where.tenant_id);
      const take = args.take ?? filtered.length;
      return filtered.slice(0, take);
    },
    upsert: async (args) => {
      maybeThrow();
      const { tenant_id, idempotency_key } =
        args.where.tenant_id_idempotency_key;
      const existing = rows.find(
        (r) =>
          r.tenant_id === tenant_id && r.idempotency_key === idempotency_key
      );
      if (existing !== undefined) {
        return existing;
      }
      const createdAt =
        options?.useDateTimestamps === true
          ? new Date(args.create.created_at ?? "2026-12-15T10:00:00.000Z")
          : typeof args.create.created_at === "string"
            ? args.create.created_at
            : (args.create.created_at?.toISOString() ??
              "2026-12-15T10:00:00.000Z");
      const updatedAt =
        options?.useDateTimestamps === true
          ? new Date(args.create.updated_at ?? "2026-12-15T10:00:00.000Z")
          : typeof args.create.updated_at === "string"
            ? args.create.updated_at
            : (args.create.updated_at?.toISOString() ??
              "2026-12-15T10:00:00.000Z");
      const created: PrismaStateRow = {
        id: args.create.id,
        tenant_id: args.create.tenant_id,
        idempotency_key: args.create.idempotency_key,
        status: args.create.status,
        payload_json: args.create.payload_json,
        audit_checksum: args.create.audit_checksum,
        created_at: createdAt,
        updated_at: updatedAt,
      };
      rows.push(created);
      return created;
    },
  };
};

describe("Coverage completeness across core/w3c modules", () => {
  const tempDirs: string[] = [];
  const serverClosers: Array<() => Promise<void>> = [];

  afterEach(async () => {
    for (const close of serverClosers.splice(0, serverClosers.length)) {
      await close();
    }
    for (const dir of tempDirs.splice(0, tempDirs.length)) {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("re-exports all key symbols from core/w3c/index.ts barrel", () => {
    expect(w3cIndex.DTCG_CONTRACT_ID).toBe("contracts.design.tokens.dtcg.v1");
    expect(w3cIndex.AST_TAGGER_CONTRACT_ID).toBe("contracts.ast.tagger.v1");
    expect(w3cIndex.W3C_EVENT_TYPE).toBe(W3C_EVENT_TYPE);
    expect(typeof w3cIndex.validateCompileTokensRequest).toBe("function");
    expect(typeof w3cIndex.extractTokenEntries).toBe("function");
    expect(typeof w3cIndex.buildAndValidateDag).toBe("function");
    expect(typeof w3cIndex.resolveTokenGraph).toBe("function");
    expect(typeof w3cIndex.compileAstTags).toBe("function");
    expect(typeof w3cIndex.createChecksumStateMachine).toBe("function");
    expect(typeof w3cIndex.verifyTransitionChain).toBe("function");
    expect(typeof w3cIndex.W3cDesignTokenSystemService).toBe("function");
    expect(typeof w3cIndex.InMemoryStateRepository).toBe("function");
    expect(typeof w3cIndex.FileBackedStateRepository).toBe("function");
    expect(typeof w3cIndex.PrismaStateRepository).toBe("function");
    expect(typeof w3cIndex.W3cDesignTokenSystemAdapter).toBe("function");
    expect(typeof w3cIndex.CircuitBreaker).toBe("function");
    expect(typeof w3cIndex.withJitteredRetry).toBe("function");
    expect(typeof w3cIndex.createW3cHttpServer).toBe("function");
    expect(typeof w3cIndex.startW3cHttpServer).toBe("function");
    expect(typeof w3cIndex.handleW3cHttpRequest).toBe("function");
    expect(typeof w3cIndex.createW3cTrpcProcedures).toBe("function");
    expect(typeof w3cIndex.createDefaultW3cAdapter).toBe("function");
    expect(w3cIndex.OWN13_GOVERNANCE_MANIFEST.owner).toBe("OWN-13");
    expect(typeof w3cIndex.createW3cDesignTokenOpenApiSpec).toBe("function");
    expect(typeof w3cIndex.createW3cDesignTokenClient).toBe("function");
    expect(typeof w3cIndex.parseSseChunk).toBe("function");
    expect(typeof w3cIndex.W3cSdkError).toBe("function");
  });

  it("exercises client-sdk parseSseChunk, compile, getExecution, listExecutions, getHealth, and W3cSdkError paths", async () => {
    // parseSseChunk: comments, multi-line data, CRLF/CR, missing id, empty frames, event-only frame, no-colon line
    const parsedFrames = parseSseChunk(
      [
        ": heartbeat comment\r\n\r\n",
        "event: progress\r\nid: 1\r\ndata: line1\r\ndata: line2\r\n\r\n",
        "data: default-event-no-id\r\r",
        "event: ping-only\n\n",
        "ignoredfield\n\n",
        "   \n\n",
      ].join("")
    );
    expect(parsedFrames.length).toBe(3);
    expect(parsedFrames[0]).toEqual({
      event: "progress",
      id: "1",
      data: "line1\nline2",
    });
    expect(parsedFrames[1]).toEqual({
      event: "message",
      data: "default-event-no-id",
    });
    expect(parsedFrames[2]).toEqual({
      event: "ping-only",
      data: "",
    });

    // Custom fetchImpl covering compile, getExecution, listExecutions, getHealth, bearerToken, error envelopes, and stream errors
    const fakeOutput = {
      executionId: "w3c_sdk_001",
      tenantId: "tenant-sdk",
      idempotencyKey: "idem-sdk-0001",
      status: "COMPLETED",
      auditChecksum: "b".repeat(64),
      tokens: [],
    };

    let mode = "compile-ok";
    const mockFetch: typeof fetch = async (input, init) => {
      const url = typeof input === "string" ? input : input.toString();
      const headers = (init?.headers ?? {}) as Record<string, string>;
      expect(headers.Authorization).toBe("Bearer tok-123");

      if (mode === "compile-ok") {
        return new Response(JSON.stringify({ output: fakeOutput }), {
          status: 201,
          headers: { "content-type": "application/json" },
        });
      }
      if (mode === "compile-invalid") {
        return new Response(JSON.stringify({ unexpected: true }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      if (mode === "http-400-json") {
        return new Response(
          JSON.stringify({
            error: {
              code: "OWN13_INVALID_REQUEST",
              message: "Bad token payload",
              retryable: false,
            },
          }),
          { status: 400, headers: { "content-type": "application/json" } }
        );
      }
      if (mode === "http-503-text") {
        return new Response("upstream gateway unavailable", {
          status: 503,
          headers: { "content-type": "text/plain" },
        });
      }
      if (mode === "http-502-empty") {
        return new Response("", { status: 502 });
      }
      if (mode === "get-exec-ok") {
        expect(url).toContain("/w3c_sdk_001");
        return new Response(JSON.stringify({ result: fakeOutput }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      if (mode === "get-exec-invalid") {
        return new Response(JSON.stringify("not-an-object"), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      if (mode === "list-array") {
        return new Response(JSON.stringify([makePersistedRecord()]), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      if (mode === "list-items") {
        expect(url).toContain("?limit=5");
        return new Response(
          JSON.stringify({ items: [makePersistedRecord()] }),
          { status: 200, headers: { "content-type": "application/json" } }
        );
      }
      if (mode === "list-executions") {
        return new Response(
          JSON.stringify({ executions: [makePersistedRecord()] }),
          { status: 200, headers: { "content-type": "application/json" } }
        );
      }
      if (mode === "list-invalid") {
        return new Response(JSON.stringify({ wrong: 123 }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      if (mode === "health-ok") {
        return new Response(
          JSON.stringify({
            status: "ok",
            circuitState: "CLOSED",
            owner: "OWN-13",
            feature: "R05-F01",
          }),
          { status: 200, headers: { "content-type": "application/json" } }
        );
      }
      if (mode === "health-invalid") {
        return new Response(JSON.stringify([]), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      if (mode === "stream-error-event") {
        const body =
          'event: error\nid: err1\ndata: {"code":"OWN13_PROVIDER_UNAVAILABLE","message":"Pool down","retryable":true}\n\n';
        return new Response(body, {
          status: 200,
          headers: { "content-type": "text/event-stream" },
        });
      }
      if (mode === "stream-result-event") {
        const body = [
          "event: message\ndata: not-json\n\n",
          `event: result\nid: fin1\ndata: ${JSON.stringify({ eventType: W3C_EVENT_TYPE, output: fakeOutput })}\n\n`,
        ].join("");
        return new Response(body, {
          status: 200,
          headers: { "content-type": "text/event-stream" },
        });
      }
      if (mode === "stream-incomplete") {
        return new Response(
          'event: progress\ndata: {"stage":"VALIDATING"}\n\n',
          {
            status: 200,
            headers: { "content-type": "text/event-stream" },
          }
        );
      }
      return new Response("not found", { status: 404 });
    };

    const client = createW3cDesignTokenClient({
      baseUrl: `http://127.0.0.1:4000${W3C_API_BASE_PATH}/`,
      tenantId: "tenant-sdk",
      actorId: "actor-sdk",
      scopes: ["w3c:tokens:write", "w3c:tokens:read"],
      bearerToken: "tok-123",
      fetchImpl: mockFetch,
    });

    const compileInput = {
      idempotencyKey: "idem-sdk-0001",
      tokens: { color: { a: { $type: "color", $value: "#111111" } } },
      astRules: [
        { selector: "Btn", tag: "btn.tag", tokenBindings: { c: "color.a" } },
      ],
      options: { cssPrefix: "sdk" },
      traceId: "trace-sdk-1",
      correlationId: "corr-sdk-1",
    };

    const compiled = await client.compile(compileInput);
    expect(compiled.executionId).toBe("w3c_sdk_001");

    mode = "compile-invalid";
    await expect(client.compile(compileInput)).rejects.toThrow(W3cSdkError);

    mode = "http-400-json";
    try {
      await client.compile(compileInput);
      expect.unreachable("Expected 400 error");
    } catch (error) {
      expect(error).toBeInstanceOf(W3cSdkError);
      const sdkErr = error as W3cSdkError;
      expect(sdkErr.statusCode).toBe(400);
      expect(sdkErr.code).toBe("OWN13_INVALID_REQUEST");
      expect(sdkErr.retryable).toBe(false);
    }

    mode = "http-503-text";
    try {
      await client.compile(compileInput);
      expect.unreachable("Expected 503 plain text error");
    } catch (error) {
      expect(error).toBeInstanceOf(W3cSdkError);
      const sdkErr = error as W3cSdkError;
      expect(sdkErr.statusCode).toBe(503);
      expect(sdkErr.code).toBe("HTTP_503");
      expect(sdkErr.retryable).toBe(true);
    }

    mode = "http-502-empty";
    await expect(client.compile(compileInput)).rejects.toThrow(W3cSdkError);

    mode = "get-exec-ok";
    const fetched = await client.getExecution("w3c_sdk_001");
    expect(fetched.executionId).toBe("w3c_sdk_001");

    mode = "get-exec-invalid";
    await expect(client.getExecution("w3c_sdk_001")).rejects.toThrow(
      W3cSdkError
    );

    mode = "http-400-json";
    await expect(client.getExecution("w3c_sdk_001")).rejects.toThrow(
      W3cSdkError
    );

    mode = "list-array";
    expect((await client.listExecutions()).length).toBe(1);
    mode = "list-items";
    expect((await client.listExecutions(5)).length).toBe(1);
    mode = "list-executions";
    expect((await client.listExecutions()).length).toBe(1);
    mode = "list-invalid";
    await expect(client.listExecutions()).rejects.toThrow(W3cSdkError);
    mode = "http-503-text";
    await expect(client.listExecutions()).rejects.toThrow(W3cSdkError);

    mode = "health-ok";
    const health = await client.getHealth();
    expect(health.status).toBe("ok");
    expect(health.circuitState).toBe("CLOSED");
    mode = "health-invalid";
    await expect(client.getHealth()).rejects.toThrow(W3cSdkError);
    mode = "http-503-text";
    await expect(client.getHealth()).rejects.toThrow(W3cSdkError);

    mode = "stream-error-event";
    try {
      await client.compileStream(compileInput, () => {});
      expect.unreachable("Expected SSE error event to throw");
    } catch (error) {
      expect(error).toBeInstanceOf(W3cSdkError);
      expect((error as W3cSdkError).code).toBe("OWN13_PROVIDER_UNAVAILABLE");
    }

    mode = "stream-result-event";
    let resultEventCount = 0;
    const streamOut = await client.compileStream(compileInput, () => {
      resultEventCount += 1;
    });
    expect(streamOut.executionId).toBe("w3c_sdk_001");
    expect(resultEventCount).toBe(1);

    mode = "stream-incomplete";
    await expect(client.compileStream(compileInput, () => {})).rejects.toThrow(
      W3cSdkError
    );

    mode = "http-400-json";
    await expect(client.compileStream(compileInput, () => {})).rejects.toThrow(
      W3cSdkError
    );
  });

  it("exercises InMemoryStateRepository, FileBackedStateRepository, and PrismaStateRepository with fallback", async () => {
    // InMemoryStateRepository: sorting, limit clamping, upsertAtomic conflict branch, hydrate/export
    const mem = new InMemoryStateRepository();
    expect(await mem.findByIdForTenant("missing", "id1")).toBeNull();
    expect(await mem.findByTenantAndKey("missing", "k1")).toBeNull();
    expect(await mem.listByTenant("missing")).toEqual([]);

    const rec1 = makePersistedRecord({
      id: "id-1",
      idempotency_key: "key-1",
      created_at: "2026-12-15T10:00:00.000Z",
      updated_at: "2026-12-15T10:00:00.000Z",
    });
    const rec2 = makePersistedRecord({
      id: "id-2",
      idempotency_key: "key-2",
      created_at: "2026-12-15T10:01:00.000Z",
      updated_at: "2026-12-15T10:02:00.000Z",
    });
    const rec3 = makePersistedRecord({
      id: "id-3",
      idempotency_key: "key-3",
      created_at: "2026-12-15T10:00:30.000Z",
      updated_at: "2026-12-15T10:00:00.000Z",
    });

    const firstUpsert = await mem.upsertAtomic(rec1);
    expect(firstUpsert.created).toBe(true);
    const conflictUpsert = await mem.upsertAtomic({
      ...rec1,
      id: "id-conflict",
    });
    expect(conflictUpsert.created).toBe(false);
    expect(conflictUpsert.record.id).toBe("id-1");

    await mem.upsertAtomic(rec2);
    await mem.upsertAtomic(rec3);

    expect((await mem.listByTenant("tenant-repo", 0)).length).toBe(1);
    expect((await mem.listByTenant("tenant-repo", 9999)).length).toBe(3);
    expect((await mem.listByTenant("tenant-repo", Number.NaN)).length).toBe(3);
    expect((await mem.listByTenant("tenant-repo")).map((r) => r.id)).toEqual([
      "id-2",
      "id-3",
      "id-1",
    ]);

    const exported = mem.exportAllRecords();
    const memCopy = new InMemoryStateRepository();
    memCopy.hydrateRecords(exported);
    expect(
      await memCopy.findByTenantAndKey("tenant-repo", "key-2")
    ).not.toBeNull();

    // FileBackedStateRepository: ENOENT bootstrap, empty file, array snapshot, listByTenant, duplicate upsert
    const dir = await mkdtemp(join(tmpdir(), "w3c-cov-repo-"));
    tempDirs.push(dir);
    const fileRepo = new FileBackedStateRepository({ dataDir: dir });
    expect(fileRepo.getSnapshotPath()).toContain(STATE_ENTITY_NAME);
    expect(await fileRepo.listByTenant("tenant-repo")).toEqual([]);
    expect((await fileRepo.upsertAtomic(rec1)).created).toBe(true);
    expect((await fileRepo.upsertAtomic(rec1)).created).toBe(false);
    expect((await fileRepo.listByTenant("tenant-repo", 10)).length).toBe(1);

    const emptyDir = await mkdtemp(join(tmpdir(), "w3c-cov-empty-"));
    tempDirs.push(emptyDir);
    await writeFile(join(emptyDir, "empty.json"), "   ", "utf8");
    const emptyRepo = new FileBackedStateRepository({
      dataDir: emptyDir,
      fileName: "empty.json",
    });
    expect(await emptyRepo.listByTenant("tenant-repo")).toEqual([]);

    const arrDir = await mkdtemp(join(tmpdir(), "w3c-cov-arr-"));
    tempDirs.push(arrDir);
    await writeFile(join(arrDir, "arr.json"), JSON.stringify([rec1]), "utf8");
    const arrRepo = new FileBackedStateRepository({
      dataDir: arrDir,
      fileName: "arr.json",
    });
    expect(
      await arrRepo.findByTenantAndKey("tenant-repo", "key-1")
    ).not.toBeNull();

    // PrismaStateRepository: normal delegate with Date timestamps
    const delegate = createInMemoryPrismaDelegate({ useDateTimestamps: true });
    const prismaRepo = new PrismaStateRepository({ delegate });
    expect(
      await prismaRepo.findByIdForTenant("tenant-repo", "missing")
    ).toBeNull();
    expect(
      await prismaRepo.findByTenantAndKey("tenant-repo", "missing")
    ).toBeNull();

    const pCreated = await prismaRepo.upsertAtomic(rec1);
    expect(pCreated.created).toBe(true);
    const pDup = await prismaRepo.upsertAtomic(rec1);
    expect(pDup.created).toBe(false);
    expect(
      (await prismaRepo.findByIdForTenant("tenant-repo", "id-1"))?.id
    ).toBe("id-1");
    expect(
      (await prismaRepo.findByTenantAndKey("tenant-repo", "key-1"))?.id
    ).toBe("id-1");
    expect((await prismaRepo.listByTenant("tenant-repo", 5)).length).toBe(1);

    // PrismaStateRepository: automatic fallback to InMemoryStateRepository when delegate throws
    const failingDelegate = createInMemoryPrismaDelegate({ shouldThrow: true });
    const fallbackMem = new InMemoryStateRepository();
    const prismaWithFallback = new PrismaStateRepository({
      delegate: failingDelegate,
      fallback: fallbackMem,
    });

    const fbUpsert = await prismaWithFallback.upsertAtomic(rec2);
    expect(fbUpsert.created).toBe(true);
    expect(
      (await prismaWithFallback.findByIdForTenant("tenant-repo", "id-2"))?.id
    ).toBe("id-2");
    expect(
      (await prismaWithFallback.findByTenantAndKey("tenant-repo", "key-2"))?.id
    ).toBe("id-2");
    expect(
      (await prismaWithFallback.listByTenant("tenant-repo", 5)).length
    ).toBe(1);

    // Without fallback, PrismaStateRepository rethrows delegate errors
    const prismaNoFallback = new PrismaStateRepository({
      delegate: failingDelegate,
    });
    await expect(
      prismaNoFallback.findByIdForTenant("tenant-repo", "id-2")
    ).rejects.toThrow("Simulated Prisma connection failure");
  });

  it("exercises all 14 DTCG types in compiler-dag and schema validation error branches", () => {
    const allTypesTree: Record<string, unknown> = {
      primitive: {
        $type: "color",
        blueHex: { $value: "#1d4ed8", $description: "Brand blue" },
        blueRgb: { $value: "rgb(29, 78, 216)" },
        blueHsl: { $value: "hsl(224, 76%, 48%)" },
        blueOklch: { $value: "oklch(0.55 0.22 260)" },
        namedColor: { $value: "rebeccapurple", $deprecated: true },
        structColorAlpha: {
          $value: {
            colorSpace: "srgb",
            components: [0.1, 0.3, 0.85],
            alpha: 0.5,
          },
        },
        structColorOpaque: {
          $value: {
            colorSpace: "srgb",
            components: [0.1, 0.3, 0.85],
          },
        },
      },
      sizing: {
        px: { $type: "dimension", $value: "16px" },
        objDim: { $type: "dimension", $value: { value: 24, unit: "px" } },
      },
      typo: {
        familyStr: { $type: "fontFamily", $value: "Inter" },
        familyArr: {
          $type: "fontFamily",
          $value: ["Inter", "Helvetica Neue", "sans-serif"],
        },
        weightNum: { $type: "fontWeight", $value: 700 },
        weightKw: { $type: "fontWeight", $value: "bold" },
        lineNum: { $type: "number", $value: 1.5 },
        composite: {
          $type: "typography",
          $value: {
            fontFamily: "{typo.familyArr}",
            fontSize: "{sizing.px}",
            fontWeight: "{typo.weightNum}",
            letterSpacing: "0.02em",
            lineHeight: "{typo.lineNum}",
          },
        },
      },
      motion: {
        durStr: { $type: "duration", $value: "150ms" },
        durObj: { $type: "duration", $value: { value: 0.25, unit: "s" } },
        ease: { $type: "cubicBezier", $value: [0.2, 0, 0, 1] },
        transWithDelay: {
          $type: "transition",
          $value: {
            duration: "{motion.durStr}",
            delay: "50ms",
            timingFunction: "{motion.ease}",
          },
        },
        transNoDelay: {
          $type: "transition",
          $value: {
            duration: "200ms",
            timingFunction: [0.4, 0, 0.2, 1],
          },
        },
      },
      decor: {
        strokeStr: { $type: "strokeStyle", $value: "dashed" },
        strokeObj: {
          $type: "strokeStyle",
          $value: { dashArray: ["4px", "2px"], lineCap: "round" },
        },
        border: {
          $type: "border",
          $value: {
            color: "{primitive.blueHex}",
            width: "2px",
            style: "solid",
          },
        },
        shadowOne: {
          $type: "shadow",
          $value: {
            color: "{primitive.blueHex}",
            offsetX: "0px",
            offsetY: "4px",
            blur: "12px",
            spread: "1px",
            inset: true,
          },
        },
        shadowList: {
          $type: "shadow",
          $value: [
            {
              color: "{primitive.blueRgb}",
              offsetX: "0px",
              offsetY: "2px",
              blur: "4px",
            },
            {
              color: "#000000",
              offsetX: "0px",
              offsetY: "8px",
              blur: "16px",
            },
          ],
        },
        grad: {
          $type: "gradient",
          $value: [
            { color: "{primitive.blueHex}", position: 0 },
            { color: "#ffffff", position: 1 },
          ],
        },
        label: { $type: "string", $value: "atelier" },
        embedded: {
          $type: "string",
          $value: "prefix-{decor.label}-{sizing.px}",
          $extensions: { "com.atelier": { tier: "semantic" } },
        },
      },
      inferred: {
        hex: { $value: "#ff0000" },
        dim: { $value: "8px" },
        dur: { $value: "100ms" },
        num: { $value: 42 },
        bez: { $value: [0.1, 0.2, 0.3, 0.4] },
        str: { $value: "plain-text" },
      },
    };

    const entries = extractTokenEntries(allTypesTree);
    const dag = buildAndValidateDag(entries);
    const graph = resolveTokenGraph(entries, dag, "cov");

    expect(graph.cssVariables["--cov-decor-border"]).toBe("2px solid #1d4ed8");
    expect(graph.cssVariables["--cov-decor-embedded"]).toBe(
      "prefix-atelier-16px"
    );
    expect(graph.cssVariables["--cov-decor-grad"]).toContain(
      "linear-gradient("
    );
    expect(graph.cssVariables["--cov-decor-shadow-one"]).toContain("inset");
    expect(graph.cssVariables["--cov-decor-shadow-list"]).toContain(", ");
    expect(graph.cssVariables["--cov-motion-trans-with-delay"]).toContain(
      "cubic-bezier(0.2, 0, 0, 1)"
    );
    expect(graph.cssVariables["--cov-typo-composite"]).toContain(
      '"Helvetica Neue"'
    );
    expect(graph.cssVariables["--cov-primitive-struct-color-alpha"]).toContain(
      "/ 0.5"
    );

    // Compiler error branches
    expect(() =>
      extractTokenEntries({ badGroup: { $type: "bogusType" } })
    ).toThrow(DagValidationError);
    expect(() =>
      extractTokenEntries({ tok: { $type: "bogusType", $value: "x" } })
    ).toThrow(DagValidationError);
    expect(() =>
      extractTokenEntries({ "bad.key": { $type: "string", $value: "x" } })
    ).toThrow(DagValidationError);
    expect(() => extractTokenEntries({ badNode: "not-an-object" })).toThrow(
      DagValidationError
    );
    expect(() =>
      extractTokenEntries({
        ["k".repeat(COMPLEXITY_BOUNDS.MAX_TOKEN_PATH_LENGTH + 5)]: {
          $type: "string",
          $value: "x",
        },
      })
    ).toThrow(DagValidationError);

    const selfLoop = extractTokenEntries({
      self: { $type: "color", $value: "{self}" },
    });
    expect(() => buildAndValidateDag(selfLoop)).toThrow(DagValidationError);

    const badResolvedEntries = extractTokenEntries({
      num: { $type: "number", $value: 42 },
      badColor: { $type: "color", $value: "{num}" },
    });
    const badResolvedDag = buildAndValidateDag(badResolvedEntries);
    expect(() => resolveTokenGraph(badResolvedEntries, badResolvedDag)).toThrow(
      DagValidationError
    );

    expect(() =>
      compileAstTags(
        [
          {
            selector: "Box",
            tag: "box.proto",
            tokenBindings: Object.defineProperty({}, "__proto__", {
              value: "primitive.blueHex",
              enumerable: true,
            }) as Record<string, string>,
          },
        ],
        graph.tokenMap
      )
    ).toThrow(DagValidationError);

    // Schema invalid type value branches across all 14 types
    expect(
      validateDtcgValueByType("color", {
        colorSpace: "srgb",
        components: [0.1, 0.2, 0.3],
        alpha: 1.5,
      })
    ).not.toBeNull();
    expect(
      validateDtcgValueByType("dimension", { value: 10, unit: "parsecs" })
    ).not.toBeNull();
    expect(validateDtcgValueByType("fontWeight", "ultra-mega")).not.toBeNull();
    expect(
      validateDtcgValueByType("duration", { value: -1, unit: "ms" })
    ).not.toBeNull();
    expect(validateDtcgValueByType("cubicBezier", [0.1, 0.2])).not.toBeNull();
    expect(validateDtcgValueByType("strokeStyle", "zigzag")).not.toBeNull();
    expect(
      validateDtcgValueByType("strokeStyle", {
        dashArray: ["4px"],
        lineCap: "invalid",
      })
    ).not.toBeNull();
    expect(validateDtcgValueByType("border", "1px solid red")).not.toBeNull();
    expect(
      validateDtcgValueByType("border", {
        color: "bad",
        width: "1px",
        style: "solid",
      })
    ).not.toBeNull();
    expect(
      validateDtcgValueByType("border", {
        color: "#000",
        width: "bad",
        style: "solid",
      })
    ).not.toBeNull();
    expect(
      validateDtcgValueByType("border", {
        color: "#000",
        width: "1px",
        style: "bad",
      })
    ).not.toBeNull();
    expect(validateDtcgValueByType("transition", "200ms")).not.toBeNull();
    expect(
      validateDtcgValueByType("transition", {
        duration: "bad",
        timingFunction: [0, 0, 1, 1],
      })
    ).not.toBeNull();
    expect(
      validateDtcgValueByType("transition", {
        duration: "100ms",
        delay: "bad",
        timingFunction: [0, 0, 1, 1],
      })
    ).not.toBeNull();
    expect(
      validateDtcgValueByType("transition", {
        duration: "100ms",
        timingFunction: "ease",
      })
    ).not.toBeNull();
    expect(validateDtcgValueByType("shadow", [])).not.toBeNull();
    expect(
      validateDtcgValueByType("shadow", {
        color: "#000",
        offsetX: "0px",
        offsetY: "0px",
        blur: "4px",
        inset: "yes",
      })
    ).not.toBeNull();
    expect(validateDtcgValueByType("gradient", [])).not.toBeNull();
    expect(
      validateDtcgValueByType("gradient", [{ color: "#000", position: 2 }])
    ).not.toBeNull();
    expect(validateDtcgValueByType("typography", "16px Inter")).not.toBeNull();
    expect(
      validateDtcgValueByType("typography", {
        fontFamily: "Inter",
        fontSize: "16px",
        lineHeight: -2,
      })
    ).not.toBeNull();
    expect(validateDtcgValueByType("string", 123)).not.toBeNull();

    // Request validation invalid options & astRules branches
    const badReq = validateCompileTokensRequest({
      schemaVersion: "1.0.0",
      contractId: "wrong.contract",
      astContractId: "wrong.ast",
      tenantId: "tenant-1",
      idempotencyKey: "idem-bad-options-01",
      tokens: "not-an-object",
      astRules: [
        "not-an-object",
        {
          selector: "",
          tag: "bad tag!",
          tokenBindings: { ok: "" },
          priority: Number.POSITIVE_INFINITY,
        },
      ],
      options: {
        cssPrefix: "123-bad",
        strictMode: "yes",
        offlineFallback: "no",
        maxDepth: 0,
        maxNodes: 999999,
      },
    });
    expect(badReq.ok).toBe(false);
    if (!badReq.ok) {
      expect(badReq.issues.length).toBeGreaterThanOrEqual(8);
    }

    const validWithAllOptions = validateCompileTokensRequest({
      schemaVersion: "1.0.0",
      tenantId: "tenant-1",
      idempotencyKey: "idem-good-options-01",
      tokens: { c: { $type: "color", $value: "#111111" } },
      options: {
        cssPrefix: "ws",
        strictMode: true,
        offlineFallback: true,
        maxDepth: 8,
        maxNodes: 256,
      },
    });
    expect(validWithAllOptions.ok).toBe(true);
  });

  it("exercises http-sse-server list, live GET SSE stream with AbortController, startW3cHttpServer, 405/404, Bearer auth, and trpc-bridge createDefaultW3cAdapter", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "w3c-http-start-"));
    tempDirs.push(dataDir);

    const started = await startW3cHttpServer({ dataDir });
    serverClosers.push(started.close);

    // Bearer auth with structured key=value claims
    const bearerHeader =
      "Bearer tenant=tenant-live;actor=actor-live;scopes=w3c:tokens:read,w3c:tokens:write";

    // Start live GET ?stream=true SSE subscription with AbortController
    const abortController = new AbortController();
    const sseResponse = await fetch(
      `${started.baseUrl}${W3C_API_BASE_PATH}?stream=true`,
      {
        method: "GET",
        headers: {
          accept: "text/event-stream",
          authorization: bearerHeader,
        },
        signal: abortController.signal,
      }
    );
    expect(sseResponse.status).toBe(200);
    expect(sseResponse.body).not.toBeNull();

    const reader = sseResponse.body!.getReader();
    const decoder = new TextDecoder();

    // Read initial ": connected" comment chunk
    const firstChunk = await reader.read();
    expect(decoder.decode(firstChunk.value)).toContain(": connected");

    // Trigger a compile via POST with Bearer auth -> should emit live SSE event
    const postRes = await fetch(`${started.baseUrl}${W3C_API_BASE_PATH}`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: bearerHeader,
        "idempotency-key": "idem-live-sse-0001",
      },
      body: JSON.stringify({
        schemaVersion: "1.0.0",
        tokens: { color: { brand: { $type: "color", $value: "#2563eb" } } },
      }),
    });
    expect(postRes.status).toBe(201);

    const liveEventChunk = await reader.read();
    const liveEventText = decoder.decode(liveEventChunk.value);
    expect(liveEventText).toContain(W3C_EVENT_TYPE);

    abortController.abort();
    try {
      await reader.cancel();
    } catch {
      // Expected on abort
    }

    // GET list executions with ?limit=5
    const listRes = await fetch(
      `${started.baseUrl}${W3C_API_BASE_PATH}?limit=5`,
      {
        method: "GET",
        headers: { authorization: bearerHeader },
      }
    );
    expect(listRes.status).toBe(200);
    const listBody = (await listRes.json()) as {
      tenantId: string;
      count: number;
      items: PersistedStateRecord[];
    };
    expect(listBody.tenantId).toBe("tenant-live");
    expect(listBody.count).toBe(1);

    // PUT and DELETE -> 405 Method Not Allowed
    const putRes = await fetch(`${started.baseUrl}${W3C_API_BASE_PATH}`, {
      method: "PUT",
      headers: { authorization: bearerHeader },
    });
    expect(putRes.status).toBe(405);

    const delRes = await fetch(`${started.baseUrl}${W3C_API_BASE_PATH}`, {
      method: "DELETE",
      headers: { authorization: bearerHeader },
    });
    expect(delRes.status).toBe(405);

    // POST on health -> 405
    const healthPost = await fetch(`${started.baseUrl}${W3C_HEALTH_PATH}`, {
      method: "POST",
    });
    expect(healthPost.status).toBe(405);

    // Unknown path -> 404
    const unknownRes = await fetch(`${started.baseUrl}/api/v2/does-not-exist`);
    expect(unknownRes.status).toBe(404);

    // Opaque Bearer token (default scopes) + Content-Length > 1 MiB -> 413 via handleW3cHttpRequest
    const oversizedHeaderReq = new Request(
      `http://127.0.0.1${W3C_API_BASE_PATH}`,
      {
        method: "POST",
        headers: {
          authorization: "Bearer opaque-jwt-token",
          "x-tenant-id": "tenant-live",
          "x-actor-id": "actor-live",
          "content-length": String(MAX_REQUEST_BODY_BYTES + 10),
        },
        body: "{}",
      }
    );
    const oversizedHeaderRes = await handleW3cHttpRequest(
      oversizedHeaderReq,
      started.adapter
    );
    expect(oversizedHeaderRes.status).toBe(413);

    // POST SSE error frame when compile fails schema validation
    const sseErrorReq = new Request(`http://127.0.0.1${W3C_API_BASE_PATH}`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "text/event-stream",
        authorization: bearerHeader,
      },
      body: JSON.stringify({
        schemaVersion: "9.9.9",
        idempotencyKey: "idem-sse-err-0001",
        tokens: {},
      }),
    });
    const sseErrorRes = await handleW3cHttpRequest(
      sseErrorReq,
      started.adapter
    );
    expect(sseErrorRes.status).toBe(200);
    const sseErrorText = await sseErrorRes.text();
    expect(sseErrorText).toContain("OWN13_INVALID_REQUEST");

    // trpc-bridge: createDefaultW3cAdapter() (in-memory & feature-disabled error propagation)
    const defaultAdapter = createDefaultW3cAdapter();
    expect(defaultAdapter.getHealth().status).toBe("ok");

    const disabledAdapter = createDefaultW3cAdapter({
      dataDir,
      isFeatureEnabled: () => false,
    });
    const disabledTrpc = createW3cTrpcProcedures(disabledAdapter);
    const auth: AuthContext = {
      tenantId: "tenant-live",
      actorId: "actor-live",
      scopes: ["w3c:tokens:write", "w3c:tokens:read"],
    };

    await expect(
      disabledTrpc.compile(auth, {
        schemaVersion: "1.0.0",
        tenantId: "tenant-live",
        idempotencyKey: "idem-trpc-disabled-01",
        tokens: { a: { $type: "color", $value: "#111111" } },
      })
    ).rejects.toThrow(W3cAdapterError);

    await expect(
      disabledTrpc.getExecution(auth, {
        tenantId: "tenant-other",
        executionId: "w3c_any",
      })
    ).rejects.toThrow(W3cAdapterError);

    await expect(
      disabledTrpc.listExecutions(auth, {
        tenantId: "tenant-other",
      })
    ).rejects.toThrow(W3cAdapterError);
  });
});

describe("Agent 5 audit remediation regressions", () => {
  it("maps DagValidationError to HTTP 422 without tripping circuit breaker and supports GET /{executionId} + live getHealth()", async () => {
    const repo = new InMemoryStateRepository();
    const service = new w3cIndex.W3cDesignTokenSystemService({
      repository: repo,
    });
    const adapter = new w3cIndex.W3cDesignTokenSystemAdapter({ service });
    const server = w3cIndex.createW3cHttpServer(adapter);

    await new Promise<void>((resolve) => {
      server.listen(0, "127.0.0.1", () => resolve());
    });
    const addr = server.address();
    if (!addr || typeof addr === "string") {
      throw new Error("Expected TCP server address");
    }
    const baseUrl = `http://127.0.0.1:${addr.port}`;
    const client = createW3cDesignTokenClient({
      baseUrl,
      tenantId: "tenant-audit-1",
      actorId: "actor-audit-1",
      scopes: ["w3c:tokens:write", "w3c:tokens:read"],
    });

    try {
      // 1. Send 6 cyclic token payloads -> each must return 422 and NEVER trip the 5-fail circuit breaker
      for (let i = 0; i < 6; i += 1) {
        const res = await fetch(
          `${baseUrl}/api/v2/rj_webstudio/w3c-design-token-system`,
          {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              "x-tenant-id": "tenant-audit-1",
              "x-actor-id": "actor-audit-1",
              "x-scopes": "w3c:tokens:write,w3c:tokens:read",
              "Idempotency-Key": `audit-cycle-key-000${i}`,
            },
            body: JSON.stringify({
              schemaVersion: "1.0.0",
              tenantId: "tenant-audit-1",
              idempotencyKey: `audit-cycle-key-000${i}`,
              tokens: {
                color: {
                  $type: "color",
                  a: { $value: "{color.b}" },
                  b: { $value: "{color.a}" },
                },
              },
            }),
          }
        );
        expect(res.status).toBe(422);
      }

      // 2. Circuit breaker must still be CLOSED and SDK getHealth() must read "CLOSED"
      const health = await client.getHealth();
      expect(health.status).toBe("ok");
      expect(health.circuitState).toBe("CLOSED");

      // 3. Compile valid tokens and fetch via path param GET /{executionId}
      const compiled = await client.compile({
        idempotencyKey: "audit-valid-key-0001",
        tokens: { color: { $type: "color", brand: { $value: "#123456" } } },
      });
      const fetched = await client.getExecution(compiled.executionId);
      expect(fetched.executionId).toBe(compiled.executionId);
      expect(fetched.auditChecksum).toBe(compiled.auditChecksum);
    } finally {
      await new Promise<void>((resolve, reject) => {
        server.close((err?: Error) => (err ? reject(err) : resolve()));
      });
    }
  });
});
