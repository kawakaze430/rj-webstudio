-- R05 Batch 6 (R05-F26..R05-F30) PostgreSQL idempotent migration
-- Part of #1 (R05-F26, R05-F27, R05-F28, R05-F29, R05-F30)

CREATE TABLE IF NOT EXISTS "rj_webstudio_comms_delivery_log_f26" (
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
  CONSTRAINT "rj_webstudio_comms_delivery_log_f26_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "rj_webstudio_comms_delivery_log_f26_tenantId_idempotencyKey_key"
  ON "rj_webstudio_comms_delivery_log_f26"("tenantId", "idempotencyKey");
CREATE INDEX IF NOT EXISTS "rj_webstudio_comms_delivery_log_f26_tenantId_deletedAt_updatedAt_idx"
  ON "rj_webstudio_comms_delivery_log_f26"("tenantId", "deletedAt", "updatedAt");

CREATE TABLE IF NOT EXISTS "rj_webstudio_enterprise_scim_sync_f27" (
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
  CONSTRAINT "rj_webstudio_enterprise_scim_sync_f27_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "rj_webstudio_enterprise_scim_sync_f27_tenantId_idempotencyKey_key"
  ON "rj_webstudio_enterprise_scim_sync_f27"("tenantId", "idempotencyKey");
CREATE INDEX IF NOT EXISTS "rj_webstudio_enterprise_scim_sync_f27_tenantId_deletedAt_updatedAt_idx"
  ON "rj_webstudio_enterprise_scim_sync_f27"("tenantId", "deletedAt", "updatedAt");

CREATE TABLE IF NOT EXISTS "rj_webstudio_graph_sync_entities_f28" (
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
  CONSTRAINT "rj_webstudio_graph_sync_entities_f28_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "rj_webstudio_graph_sync_entities_f28_tenantId_idempotencyKey_key"
  ON "rj_webstudio_graph_sync_entities_f28"("tenantId", "idempotencyKey");
CREATE INDEX IF NOT EXISTS "rj_webstudio_graph_sync_entities_f28_tenantId_deletedAt_updatedAt_idx"
  ON "rj_webstudio_graph_sync_entities_f28"("tenantId", "deletedAt", "updatedAt");

CREATE TABLE IF NOT EXISTS "rj_webstudio_audio_media_sessions_f29" (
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
  CONSTRAINT "rj_webstudio_audio_media_sessions_f29_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "rj_webstudio_audio_media_sessions_f29_tenantId_idempotencyKey_key"
  ON "rj_webstudio_audio_media_sessions_f29"("tenantId", "idempotencyKey");
CREATE INDEX IF NOT EXISTS "rj_webstudio_audio_media_sessions_f29_tenantId_deletedAt_updatedAt_idx"
  ON "rj_webstudio_audio_media_sessions_f29"("tenantId", "deletedAt", "updatedAt");

CREATE TABLE IF NOT EXISTS "rj_webstudio_ocr_extraction_jobs_f30" (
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
  CONSTRAINT "rj_webstudio_ocr_extraction_jobs_f30_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "rj_webstudio_ocr_extraction_jobs_f30_tenantId_idempotencyKey_key"
  ON "rj_webstudio_ocr_extraction_jobs_f30"("tenantId", "idempotencyKey");
CREATE INDEX IF NOT EXISTS "rj_webstudio_ocr_extraction_jobs_f30_tenantId_deletedAt_updatedAt_idx"
  ON "rj_webstudio_ocr_extraction_jobs_f30"("tenantId", "deletedAt", "updatedAt");

CREATE TABLE IF NOT EXISTS "rj_webstudio_batch6_audit_ledger" (
  "id" TEXT NOT NULL,
  "tenantId" TEXT NOT NULL,
  "featureId" TEXT NOT NULL,
  "actorId" TEXT NOT NULL,
  "action" TEXT NOT NULL,
  "costUnits" INTEGER NOT NULL DEFAULT 1,
  "auditChecksum" TEXT NOT NULL,
  "prevChecksum" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "rj_webstudio_batch6_audit_ledger_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "rj_webstudio_batch6_audit_ledger_tenantId_featureId_createdAt_idx"
  ON "rj_webstudio_batch6_audit_ledger"("tenantId", "featureId", "createdAt");
