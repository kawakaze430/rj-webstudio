-- R05 Batch 8 (R05-F36..R05-F40) Idempotent PostgreSQL Migration

CREATE TABLE IF NOT EXISTS "rj_webstudio_regional_shard_directory_f36" (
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
    CONSTRAINT "rj_webstudio_regional_shard_directory_f36_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "rj_webstudio_regional_shard_directory_f36_tenantId_idempotencyKey_key"
    ON "rj_webstudio_regional_shard_directory_f36"("tenantId", "idempotencyKey");
CREATE INDEX IF NOT EXISTS "rj_webstudio_regional_shard_directory_f36_tenantId_deletedAt_updatedAt_idx"
    ON "rj_webstudio_regional_shard_directory_f36"("tenantId", "deletedAt", "updatedAt");

CREATE TABLE IF NOT EXISTS "rj_webstudio_ecosystem_federation_links_f37" (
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
    CONSTRAINT "rj_webstudio_ecosystem_federation_links_f37_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "rj_webstudio_ecosystem_federation_links_f37_tenantId_idempotencyKey_key"
    ON "rj_webstudio_ecosystem_federation_links_f37"("tenantId", "idempotencyKey");
CREATE INDEX IF NOT EXISTS "rj_webstudio_ecosystem_federation_links_f37_tenantId_deletedAt_updatedAt_idx"
    ON "rj_webstudio_ecosystem_federation_links_f37"("tenantId", "deletedAt", "updatedAt");

CREATE TABLE IF NOT EXISTS "rj_webstudio_web_workspace_sessions_f38" (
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
    CONSTRAINT "rj_webstudio_web_workspace_sessions_f38_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "rj_webstudio_web_workspace_sessions_f38_tenantId_idempotencyKey_key"
    ON "rj_webstudio_web_workspace_sessions_f38"("tenantId", "idempotencyKey");
CREATE INDEX IF NOT EXISTS "rj_webstudio_web_workspace_sessions_f38_tenantId_deletedAt_updatedAt_idx"
    ON "rj_webstudio_web_workspace_sessions_f38"("tenantId", "deletedAt", "updatedAt");

CREATE TABLE IF NOT EXISTS "rj_webstudio_desktop_sync_state_f39" (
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
    CONSTRAINT "rj_webstudio_desktop_sync_state_f39_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "rj_webstudio_desktop_sync_state_f39_tenantId_idempotencyKey_key"
    ON "rj_webstudio_desktop_sync_state_f39"("tenantId", "idempotencyKey");
CREATE INDEX IF NOT EXISTS "rj_webstudio_desktop_sync_state_f39_tenantId_deletedAt_updatedAt_idx"
    ON "rj_webstudio_desktop_sync_state_f39"("tenantId", "deletedAt", "updatedAt");

CREATE TABLE IF NOT EXISTS "rj_webstudio_platform_integration_bindings_f40" (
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
    CONSTRAINT "rj_webstudio_platform_integration_bindings_f40_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "rj_webstudio_platform_integration_bindings_f40_tenantId_idempotencyKey_key"
    ON "rj_webstudio_platform_integration_bindings_f40"("tenantId", "idempotencyKey");
CREATE INDEX IF NOT EXISTS "rj_webstudio_platform_integration_bindings_f40_tenantId_deletedAt_updatedAt_idx"
    ON "rj_webstudio_platform_integration_bindings_f40"("tenantId", "deletedAt", "updatedAt");

CREATE TABLE IF NOT EXISTS "rj_webstudio_batch8_audit_ledger" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "featureId" TEXT NOT NULL,
    "actorId" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "costUnits" INTEGER NOT NULL DEFAULT 1,
    "auditChecksum" TEXT NOT NULL,
    "prevChecksum" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "rj_webstudio_batch8_audit_ledger_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "rj_webstudio_batch8_audit_ledger_tenantId_featureId_createdAt_idx"
    ON "rj_webstudio_batch8_audit_ledger"("tenantId", "featureId", "createdAt");
