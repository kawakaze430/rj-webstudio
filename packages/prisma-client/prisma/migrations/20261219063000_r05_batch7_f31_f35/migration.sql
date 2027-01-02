-- R05 Batch 7 (R05-F31..R05-F35) Idempotent PostgreSQL Migration

CREATE TABLE IF NOT EXISTS "rj_webstudio_deployment_release_meta_f31" (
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
    CONSTRAINT "rj_webstudio_deployment_release_meta_f31_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "rj_webstudio_deployment_release_meta_f31_tenantId_idempotencyKey_key"
    ON "rj_webstudio_deployment_release_meta_f31"("tenantId", "idempotencyKey");
CREATE INDEX IF NOT EXISTS "rj_webstudio_deployment_release_meta_f31_tenantId_deletedAt_updatedAt_idx"
    ON "rj_webstudio_deployment_release_meta_f31"("tenantId", "deletedAt", "updatedAt");

CREATE TABLE IF NOT EXISTS "rj_webstudio_installed_extensions_f32" (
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
    CONSTRAINT "rj_webstudio_installed_extensions_f32_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "rj_webstudio_installed_extensions_f32_tenantId_idempotencyKey_key"
    ON "rj_webstudio_installed_extensions_f32"("tenantId", "idempotencyKey");
CREATE INDEX IF NOT EXISTS "rj_webstudio_installed_extensions_f32_tenantId_deletedAt_updatedAt_idx"
    ON "rj_webstudio_installed_extensions_f32"("tenantId", "deletedAt", "updatedAt");

CREATE TABLE IF NOT EXISTS "rj_webstudio_i18n_override_bundles_f33" (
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
    CONSTRAINT "rj_webstudio_i18n_override_bundles_f33_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "rj_webstudio_i18n_override_bundles_f33_tenantId_idempotencyKey_key"
    ON "rj_webstudio_i18n_override_bundles_f33"("tenantId", "idempotencyKey");
CREATE INDEX IF NOT EXISTS "rj_webstudio_i18n_override_bundles_f33_tenantId_deletedAt_updatedAt_idx"
    ON "rj_webstudio_i18n_override_bundles_f33"("tenantId", "deletedAt", "updatedAt");

CREATE TABLE IF NOT EXISTS "rj_webstudio_mobile_sync_cursors_f34" (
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
    CONSTRAINT "rj_webstudio_mobile_sync_cursors_f34_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "rj_webstudio_mobile_sync_cursors_f34_tenantId_idempotencyKey_key"
    ON "rj_webstudio_mobile_sync_cursors_f34"("tenantId", "idempotencyKey");
CREATE INDEX IF NOT EXISTS "rj_webstudio_mobile_sync_cursors_f34_tenantId_deletedAt_updatedAt_idx"
    ON "rj_webstudio_mobile_sync_cursors_f34"("tenantId", "deletedAt", "updatedAt");

CREATE TABLE IF NOT EXISTS "rj_webstudio_autonomous_agent_runs_f35" (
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
    CONSTRAINT "rj_webstudio_autonomous_agent_runs_f35_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "rj_webstudio_autonomous_agent_runs_f35_tenantId_idempotencyKey_key"
    ON "rj_webstudio_autonomous_agent_runs_f35"("tenantId", "idempotencyKey");
CREATE INDEX IF NOT EXISTS "rj_webstudio_autonomous_agent_runs_f35_tenantId_deletedAt_updatedAt_idx"
    ON "rj_webstudio_autonomous_agent_runs_f35"("tenantId", "deletedAt", "updatedAt");

CREATE TABLE IF NOT EXISTS "rj_webstudio_batch7_audit_ledger" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "featureId" TEXT NOT NULL,
    "actorId" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "costUnits" INTEGER NOT NULL DEFAULT 1,
    "auditChecksum" TEXT NOT NULL,
    "prevChecksum" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "rj_webstudio_batch7_audit_ledger_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "rj_webstudio_batch7_audit_ledger_tenantId_featureId_createdAt_idx"
    ON "rj_webstudio_batch7_audit_ledger"("tenantId", "featureId", "createdAt");
