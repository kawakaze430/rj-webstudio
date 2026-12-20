-- R05 Batch 5 (R05-F21..R05-F25) PostgreSQL idempotent migration
-- Part of #1 (R05-F21, R05-F22, R05-F23, R05-F24, R05-F25)

CREATE TABLE IF NOT EXISTS "rj_webstudio_perf_benchmark_runs_f21" (
  "id" TEXT NOT NULL,
  "tenantId" TEXT NOT NULL,
  "idempotencyKey" TEXT NOT NULL,
  "status" TEXT NOT NULL,
  "version" INTEGER NOT NULL DEFAULT 1,
  "payloadJson" JSONB NOT NULL,
  "extraMetaJson" JSONB,
  "auditChecksum" TEXT NOT NULL,
  "degraded" BOOLEAN NOT NULL DEFAULT false,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "deletedAt" TIMESTAMP(3),
  CONSTRAINT "rj_webstudio_perf_benchmark_runs_f21_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "rj_webstudio_perf_benchmark_runs_f21_tenantId_idempotencyKey_key"
  ON "rj_webstudio_perf_benchmark_runs_f21"("tenantId", "idempotencyKey");
CREATE INDEX IF NOT EXISTS "rj_webstudio_perf_benchmark_runs_f21_tenantId_deletedAt_updatedAt_idx"
  ON "rj_webstudio_perf_benchmark_runs_f21"("tenantId", "deletedAt", "updatedAt");

CREATE TABLE IF NOT EXISTS "rj_webstudio_collab_crdt_snapshots_f22" (
  "id" TEXT NOT NULL,
  "tenantId" TEXT NOT NULL,
  "idempotencyKey" TEXT NOT NULL,
  "status" TEXT NOT NULL,
  "version" INTEGER NOT NULL DEFAULT 1,
  "payloadJson" JSONB NOT NULL,
  "extraMetaJson" JSONB,
  "auditChecksum" TEXT NOT NULL,
  "degraded" BOOLEAN NOT NULL DEFAULT false,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "deletedAt" TIMESTAMP(3),
  CONSTRAINT "rj_webstudio_collab_crdt_snapshots_f22_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "rj_webstudio_collab_crdt_snapshots_f22_tenantId_idempotencyKey_key"
  ON "rj_webstudio_collab_crdt_snapshots_f22"("tenantId", "idempotencyKey");
CREATE INDEX IF NOT EXISTS "rj_webstudio_collab_crdt_snapshots_f22_tenantId_deletedAt_updatedAt_idx"
  ON "rj_webstudio_collab_crdt_snapshots_f22"("tenantId", "deletedAt", "updatedAt");

CREATE TABLE IF NOT EXISTS "rj_webstudio_report_schedules_f23" (
  "id" TEXT NOT NULL,
  "tenantId" TEXT NOT NULL,
  "idempotencyKey" TEXT NOT NULL,
  "status" TEXT NOT NULL,
  "version" INTEGER NOT NULL DEFAULT 1,
  "payloadJson" JSONB NOT NULL,
  "extraMetaJson" JSONB,
  "auditChecksum" TEXT NOT NULL,
  "degraded" BOOLEAN NOT NULL DEFAULT false,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "deletedAt" TIMESTAMP(3),
  CONSTRAINT "rj_webstudio_report_schedules_f23_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "rj_webstudio_report_schedules_f23_tenantId_idempotencyKey_key"
  ON "rj_webstudio_report_schedules_f23"("tenantId", "idempotencyKey");
CREATE INDEX IF NOT EXISTS "rj_webstudio_report_schedules_f23_tenantId_deletedAt_updatedAt_idx"
  ON "rj_webstudio_report_schedules_f23"("tenantId", "deletedAt", "updatedAt");

CREATE TABLE IF NOT EXISTS "rj_webstudio_document_export_jobs_f24" (
  "id" TEXT NOT NULL,
  "tenantId" TEXT NOT NULL,
  "idempotencyKey" TEXT NOT NULL,
  "status" TEXT NOT NULL,
  "version" INTEGER NOT NULL DEFAULT 1,
  "payloadJson" JSONB NOT NULL,
  "extraMetaJson" JSONB,
  "auditChecksum" TEXT NOT NULL,
  "degraded" BOOLEAN NOT NULL DEFAULT false,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "deletedAt" TIMESTAMP(3),
  CONSTRAINT "rj_webstudio_document_export_jobs_f24_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "rj_webstudio_document_export_jobs_f24_tenantId_idempotencyKey_key"
  ON "rj_webstudio_document_export_jobs_f24"("tenantId", "idempotencyKey");
CREATE INDEX IF NOT EXISTS "rj_webstudio_document_export_jobs_f24_tenantId_deletedAt_updatedAt_idx"
  ON "rj_webstudio_document_export_jobs_f24"("tenantId", "deletedAt", "updatedAt");

CREATE TABLE IF NOT EXISTS "rj_webstudio_experiment_assignments_f25" (
  "id" TEXT NOT NULL,
  "tenantId" TEXT NOT NULL,
  "idempotencyKey" TEXT NOT NULL,
  "status" TEXT NOT NULL,
  "version" INTEGER NOT NULL DEFAULT 1,
  "payloadJson" JSONB NOT NULL,
  "extraMetaJson" JSONB,
  "auditChecksum" TEXT NOT NULL,
  "degraded" BOOLEAN NOT NULL DEFAULT false,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "deletedAt" TIMESTAMP(3),
  CONSTRAINT "rj_webstudio_experiment_assignments_f25_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "rj_webstudio_experiment_assignments_f25_tenantId_idempotencyKey_key"
  ON "rj_webstudio_experiment_assignments_f25"("tenantId", "idempotencyKey");
CREATE INDEX IF NOT EXISTS "rj_webstudio_experiment_assignments_f25_tenantId_deletedAt_updatedAt_idx"
  ON "rj_webstudio_experiment_assignments_f25"("tenantId", "deletedAt", "updatedAt");

CREATE TABLE IF NOT EXISTS "rj_webstudio_batch5_audit_ledger" (
  "id" TEXT NOT NULL,
  "tenantId" TEXT NOT NULL,
  "featureId" TEXT NOT NULL,
  "actorId" TEXT NOT NULL,
  "action" TEXT NOT NULL,
  "costUnits" INTEGER NOT NULL DEFAULT 1,
  "auditChecksum" TEXT NOT NULL,
  "prevChecksum" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "rj_webstudio_batch5_audit_ledger_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "rj_webstudio_batch5_audit_ledger_tenantId_featureId_createdAt_idx"
  ON "rj_webstudio_batch5_audit_ledger"("tenantId", "featureId", "createdAt");
