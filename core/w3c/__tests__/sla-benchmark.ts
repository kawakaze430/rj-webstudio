import { performance } from "node:perf_hooks";
import { InMemoryStateRepository } from "../state-repository";
import { W3cDesignTokenSystemService } from "../w3c_design_token_system_service";
import type { CompileTokensRequest } from "../w3c_design_token_system_schema";

const CONTROL_OPS = 1500;
const FALLBACK_CHAOS_OPS = 100;

const SLA_THRESHOLDS = {
  maxP95Ms: 180,
  minOpsPerSec: 500,
  maxPeakMemoryMb: 1228.8, // 1.2 GB
  maxFallbackMaxMs: 500,
} as const;

const BENCH_TOKENS = {
  primitive: {
    color: {
      blue600: { $type: "color", $value: "#2563eb" },
      blue700: { $type: "color", $value: "#1d4ed8" },
      slate900: { $type: "color", $value: "#0f172a" },
      white: { $type: "color", $value: "#ffffff" },
    },
    space: {
      sm: { $type: "dimension", $value: "8px" },
      md: { $type: "dimension", $value: "16px" },
    },
  },
  semantic: {
    action: {
      primaryBg: { $type: "color", $value: "{primitive.color.blue600}" },
      primaryFg: { $type: "color", $value: "{primitive.color.white}" },
    },
    text: {
      default: { $type: "color", $value: "{primitive.color.slate900}" },
    },
  },
  component: {
    button: {
      bg: { $type: "color", $value: "{semantic.action.primaryBg}" },
      fg: { $type: "color", $value: "{semantic.action.primaryFg}" },
      pad: { $type: "dimension", $value: "{primitive.space.md}" },
    },
  },
};

const BENCH_AST_RULES = [
  {
    selector: "Button[variant='primary']",
    tag: "w3c.button.primary",
    priority: 10,
    tokenBindings: {
      backgroundColor: "component.button.bg",
      color: "component.button.fg",
      paddingInline: "component.button.pad",
    },
  },
] as const;

const percentile = (sorted: readonly number[], p: number): number => {
  if (sorted.length === 0) {
    return 0;
  }
  const index = Math.min(
    sorted.length - 1,
    Math.max(0, Math.ceil((p / 100) * sorted.length) - 1)
  );
  return sorted[index] ?? 0;
};

const round2 = (value: number): number => {
  return Math.round(value * 100) / 100;
};

const runBenchmark = async (): Promise<void> => {
  const repository = new InMemoryStateRepository();
  const service = new W3cDesignTokenSystemService({ repository });

  const controlLatenciesMs: number[] = [];
  let peakRssBytes = process.memoryUsage().rss;
  let peakHeapUsedBytes = process.memoryUsage().heapUsed;

  const sampleMemory = (): void => {
    const usage = process.memoryUsage();
    if (usage.rss > peakRssBytes) {
      peakRssBytes = usage.rss;
    }
    if (usage.heapUsed > peakHeapUsedBytes) {
      peakHeapUsedBytes = usage.heapUsed;
    }
  };

  // Warmup
  await service.compile({
    schemaVersion: "1.0.0",
    tenantId: "tenant-warmup",
    idempotencyKey: "idem-warmup-0001",
    tokens: BENCH_TOKENS,
    astRules: BENCH_AST_RULES,
  });

  const controlStart = performance.now();

  // 1,500 control ops: 750 new compiles + 750 idempotent deduplicated compiles
  for (let i = 0; i < CONTROL_OPS; i += 1) {
    const isDuplicate = i >= CONTROL_OPS / 2;
    const keyIndex = isDuplicate ? i - CONTROL_OPS / 2 : i;
    const req = {
      schemaVersion: "1.0.0" as const,
      tenantId: "tenant-bench",
      idempotencyKey: `idem-bench-${String(keyIndex).padStart(6, "0")}`,
      tokens: BENCH_TOKENS,
      astRules: BENCH_AST_RULES,
    };

    const opStart = performance.now();
    const out = await service.compile(req);
    const opDuration = performance.now() - opStart;

    if (isDuplicate && !out.deduplicated) {
      throw new Error(`Expected deduplicated=true on op ${String(i)}`);
    }

    controlLatenciesMs.push(opDuration);
    if (i % 50 === 0) {
      sampleMemory();
    }
  }

  const controlElapsedMs = performance.now() - controlStart;
  sampleMemory();

  const sortedControl = [...controlLatenciesMs].sort((a, b) => a - b);
  const p50Ms = round2(percentile(sortedControl, 50));
  const p95Ms = round2(percentile(sortedControl, 95));
  const p99Ms = round2(percentile(sortedControl, 99));
  const opsPerSec = round2((CONTROL_OPS / controlElapsedMs) * 1000);

  // 100 degraded-pool fallback chaos operations
  const fallbackLatenciesMs: number[] = [];
  for (let i = 0; i < FALLBACK_CHAOS_OPS; i += 1) {
    const fallbackReq: CompileTokensRequest = {
      schemaVersion: "1.0.0",
      tenantId: "tenant-chaos-bench",
      idempotencyKey: `idem-chaos-bench-${String(i).padStart(4, "0")}`,
      tokens: BENCH_TOKENS,
      astRules: BENCH_AST_RULES,
      options: { offlineFallback: true },
    };

    const fbStart = performance.now();
    const fbOut = service.compileDeterministicOfflineFallback(
      fallbackReq,
      "simulated_pool_degradation"
    );
    const fbDuration = performance.now() - fbStart;

    if (!fbOut.fallbackUsed || fbOut.status !== "DEGRADED_FALLBACK") {
      throw new Error(`Invalid fallback result on chaos op ${String(i)}`);
    }

    fallbackLatenciesMs.push(fbDuration);
    if (i % 20 === 0) {
      sampleMemory();
    }
  }

  const sortedFallback = [...fallbackLatenciesMs].sort((a, b) => a - b);
  const fallbackP95Ms = round2(percentile(sortedFallback, 95));
  const fallbackMaxMs = round2(sortedFallback[sortedFallback.length - 1] ?? 0);

  const peakRssMb = round2(peakRssBytes / (1024 * 1024));
  const peakHeapMb = round2(peakHeapUsedBytes / (1024 * 1024));
  const peakMemoryMb = peakRssMb;

  const passed =
    p95Ms < SLA_THRESHOLDS.maxP95Ms &&
    opsPerSec >= SLA_THRESHOLDS.minOpsPerSec &&
    peakMemoryMb <= SLA_THRESHOLDS.maxPeakMemoryMb &&
    fallbackMaxMs < SLA_THRESHOLDS.maxFallbackMaxMs;

  const report = {
    feature: "R05-F01",
    owner: "OWN-13",
    controlOps: CONTROL_OPS,
    fallbackChaosOps: FALLBACK_CHAOS_OPS,
    controlElapsedMs: round2(controlElapsedMs),
    opsPerSec,
    p50Ms,
    p95Ms,
    p99Ms,
    fallbackP95Ms,
    fallbackMaxMs,
    peakRssMb,
    peakHeapMb,
    peakMemoryMb,
    thresholds: SLA_THRESHOLDS,
    passed,
  };

  console.info(JSON.stringify(report, null, 2));

  if (!passed) {
    process.exitCode = 1;
    process.exit(1);
  }
  process.exit(0);
};

runBenchmark().catch((error: unknown) => {
  console.error(
    JSON.stringify({
      error: error instanceof Error ? error.message : String(error),
    })
  );
  process.exit(1);
});
