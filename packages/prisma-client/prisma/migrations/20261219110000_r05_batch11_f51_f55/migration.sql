-- R05 Batch 11 (R05-F51..R05-F55) Idempotent PostgreSQL Migration

CREATE TABLE IF NOT EXISTS "rj_webstudio_crdt_branches_f51" (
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
    CONSTRAINT "rj_webstudio_crdt_branches_f51_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "rj_webstudio_crdt_branches_f51_tenantId_idempotencyKey_key"
    ON "rj_webstudio_crdt_branches_f51"("tenantId", "idempotencyKey");
CREATE INDEX IF NOT EXISTS "rj_webstudio_crdt_branches_f51_tenantId_deletedAt_updatedAt_idx"
    ON "rj_webstudio_crdt_branches_f51"("tenantId", "deletedAt", "updatedAt");

CREATE TABLE IF NOT EXISTS "rj_webstudio_rebac_governance_f52" (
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
    CONSTRAINT "rj_webstudio_rebac_governance_f52_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "rj_webstudio_rebac_governance_f52_tenantId_idempotencyKey_key"
    ON "rj_webstudio_rebac_governance_f52"("tenantId", "idempotencyKey");
CREATE INDEX IF NOT EXISTS "rj_webstudio_rebac_governance_f52_tenantId_deletedAt_updatedAt_idx"
    ON "rj_webstudio_rebac_governance_f52"("tenantId", "deletedAt", "updatedAt");

CREATE TABLE IF NOT EXISTS "rj_webstudio_code_island_slots_f53" (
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
    CONSTRAINT "rj_webstudio_code_island_slots_f53_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "rj_webstudio_code_island_slots_f53_tenantId_idempotencyKey_key"
    ON "rj_webstudio_code_island_slots_f53"("tenantId", "idempotencyKey");
CREATE INDEX IF NOT EXISTS "rj_webstudio_code_island_slots_f53_tenantId_deletedAt_updatedAt_idx"
    ON "rj_webstudio_code_island_slots_f53"("tenantId", "deletedAt", "updatedAt");

CREATE TABLE IF NOT EXISTS "rj_webstudio_edge_experiments_f54" (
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
    CONSTRAINT "rj_webstudio_edge_experiments_f54_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "rj_webstudio_edge_experiments_f54_tenantId_idempotencyKey_key"
    ON "rj_webstudio_edge_experiments_f54"("tenantId", "idempotencyKey");
CREATE INDEX IF NOT EXISTS "rj_webstudio_edge_experiments_f54_tenantId_deletedAt_updatedAt_idx"
    ON "rj_webstudio_edge_experiments_f54"("tenantId", "deletedAt", "updatedAt");

CREATE TABLE IF NOT EXISTS "rj_webstudio_art_directed_media_f55" (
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
    CONSTRAINT "rj_webstudio_art_directed_media_f55_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "rj_webstudio_art_directed_media_f55_tenantId_idempotencyKey_key"
    ON "rj_webstudio_art_directed_media_f55"("tenantId", "idempotencyKey");
CREATE INDEX IF NOT EXISTS "rj_webstudio_art_directed_media_f55_tenantId_deletedAt_updatedAt_idx"
    ON "rj_webstudio_art_directed_media_f55"("tenantId", "deletedAt", "updatedAt");

CREATE TABLE IF NOT EXISTS "rj_webstudio_batch11_audit_ledger" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "featureId" TEXT NOT NULL,
    "actorId" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "costUnits" INTEGER NOT NULL DEFAULT 1,
    "auditChecksum" TEXT NOT NULL,
    "prevChecksum" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "rj_webstudio_batch11_audit_ledger_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "rj_webstudio_batch11_audit_ledger_tenantId_featureId_createdAt_idx"
    ON "rj_webstudio_batch11_audit_ledger"("tenantId", "featureId", "createdAt");
