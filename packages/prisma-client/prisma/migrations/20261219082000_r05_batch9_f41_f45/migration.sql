-- R05 Batch 9 (R05-F41..R05-F45) Idempotent PostgreSQL Migration

CREATE TABLE IF NOT EXISTS "rj_webstudio_container_queries_f41" (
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
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "deletedAt" TIMESTAMP(3),
    CONSTRAINT "rj_webstudio_container_queries_f41_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "rj_webstudio_container_queries_f41_tenantId_idempotencyKey_key"
    ON "rj_webstudio_container_queries_f41"("tenantId", "idempotencyKey");
CREATE INDEX IF NOT EXISTS "rj_webstudio_container_queries_f41_tenantId_deletedAt_updatedAt_idx"
    ON "rj_webstudio_container_queries_f41"("tenantId", "deletedAt", "updatedAt");

CREATE TABLE IF NOT EXISTS "rj_webstudio_anchor_popovers_f42" (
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
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "deletedAt" TIMESTAMP(3),
    CONSTRAINT "rj_webstudio_anchor_popovers_f42_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "rj_webstudio_anchor_popovers_f42_tenantId_idempotencyKey_key"
    ON "rj_webstudio_anchor_popovers_f42"("tenantId", "idempotencyKey");
CREATE INDEX IF NOT EXISTS "rj_webstudio_anchor_popovers_f42_tenantId_deletedAt_updatedAt_idx"
    ON "rj_webstudio_anchor_popovers_f42"("tenantId", "deletedAt", "updatedAt");

CREATE TABLE IF NOT EXISTS "rj_webstudio_scroll_animations_f43" (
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
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "deletedAt" TIMESTAMP(3),
    CONSTRAINT "rj_webstudio_scroll_animations_f43_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "rj_webstudio_scroll_animations_f43_tenantId_idempotencyKey_key"
    ON "rj_webstudio_scroll_animations_f43"("tenantId", "idempotencyKey");
CREATE INDEX IF NOT EXISTS "rj_webstudio_scroll_animations_f43_tenantId_deletedAt_updatedAt_idx"
    ON "rj_webstudio_scroll_animations_f43"("tenantId", "deletedAt", "updatedAt");

CREATE TABLE IF NOT EXISTS "rj_webstudio_dtcg_themes_f44" (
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
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "deletedAt" TIMESTAMP(3),
    CONSTRAINT "rj_webstudio_dtcg_themes_f44_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "rj_webstudio_dtcg_themes_f44_tenantId_idempotencyKey_key"
    ON "rj_webstudio_dtcg_themes_f44"("tenantId", "idempotencyKey");
CREATE INDEX IF NOT EXISTS "rj_webstudio_dtcg_themes_f44_tenantId_deletedAt_updatedAt_idx"
    ON "rj_webstudio_dtcg_themes_f44"("tenantId", "deletedAt", "updatedAt");

CREATE TABLE IF NOT EXISTS "rj_webstudio_figma_tailwind_sync_f45" (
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
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "deletedAt" TIMESTAMP(3),
    CONSTRAINT "rj_webstudio_figma_tailwind_sync_f45_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "rj_webstudio_figma_tailwind_sync_f45_tenantId_idempotencyKey_key"
    ON "rj_webstudio_figma_tailwind_sync_f45"("tenantId", "idempotencyKey");
CREATE INDEX IF NOT EXISTS "rj_webstudio_figma_tailwind_sync_f45_tenantId_deletedAt_updatedAt_idx"
    ON "rj_webstudio_figma_tailwind_sync_f45"("tenantId", "deletedAt", "updatedAt");

CREATE TABLE IF NOT EXISTS "rj_webstudio_batch9_audit_ledger" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "featureId" TEXT NOT NULL,
    "actorId" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "costUnits" INTEGER NOT NULL DEFAULT 1,
    "auditChecksum" TEXT NOT NULL,
    "prevChecksum" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "rj_webstudio_batch9_audit_ledger_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "rj_webstudio_batch9_audit_ledger_tenantId_featureId_createdAt_idx"
    ON "rj_webstudio_batch9_audit_ledger"("tenantId", "featureId", "createdAt");
