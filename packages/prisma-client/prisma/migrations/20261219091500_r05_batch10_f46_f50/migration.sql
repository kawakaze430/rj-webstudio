-- R05 Batch 10 (R05-F46..R05-F50) Idempotent PostgreSQL Migration

CREATE TABLE IF NOT EXISTS "rj_webstudio_edge_esi_fragments_f46" (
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
    CONSTRAINT "rj_webstudio_edge_esi_fragments_f46_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "rj_webstudio_edge_esi_fragments_f46_tenantId_idempotencyKey_key"
    ON "rj_webstudio_edge_esi_fragments_f46"("tenantId", "idempotencyKey");
CREATE INDEX IF NOT EXISTS "rj_webstudio_edge_esi_fragments_f46_tenantId_deletedAt_updatedAt_idx"
    ON "rj_webstudio_edge_esi_fragments_f46"("tenantId", "deletedAt", "updatedAt");

CREATE TABLE IF NOT EXISTS "rj_webstudio_geo_edge_routing_f47" (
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
    CONSTRAINT "rj_webstudio_geo_edge_routing_f47_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "rj_webstudio_geo_edge_routing_f47_tenantId_idempotencyKey_key"
    ON "rj_webstudio_geo_edge_routing_f47"("tenantId", "idempotencyKey");
CREATE INDEX IF NOT EXISTS "rj_webstudio_geo_edge_routing_f47_tenantId_deletedAt_updatedAt_idx"
    ON "rj_webstudio_geo_edge_routing_f47"("tenantId", "deletedAt", "updatedAt");

CREATE TABLE IF NOT EXISTS "rj_webstudio_cwv_carbon_gates_f48" (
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
    CONSTRAINT "rj_webstudio_cwv_carbon_gates_f48_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "rj_webstudio_cwv_carbon_gates_f48_tenantId_idempotencyKey_key"
    ON "rj_webstudio_cwv_carbon_gates_f48"("tenantId", "idempotencyKey");
CREATE INDEX IF NOT EXISTS "rj_webstudio_cwv_carbon_gates_f48_tenantId_deletedAt_updatedAt_idx"
    ON "rj_webstudio_cwv_carbon_gates_f48"("tenantId", "deletedAt", "updatedAt");

CREATE TABLE IF NOT EXISTS "rj_webstudio_locale_matrix_f49" (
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
    CONSTRAINT "rj_webstudio_locale_matrix_f49_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "rj_webstudio_locale_matrix_f49_tenantId_idempotencyKey_key"
    ON "rj_webstudio_locale_matrix_f49"("tenantId", "idempotencyKey");
CREATE INDEX IF NOT EXISTS "rj_webstudio_locale_matrix_f49_tenantId_deletedAt_updatedAt_idx"
    ON "rj_webstudio_locale_matrix_f49"("tenantId", "deletedAt", "updatedAt");

CREATE TABLE IF NOT EXISTS "rj_webstudio_logical_rtl_css_f50" (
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
    CONSTRAINT "rj_webstudio_logical_rtl_css_f50_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "rj_webstudio_logical_rtl_css_f50_tenantId_idempotencyKey_key"
    ON "rj_webstudio_logical_rtl_css_f50"("tenantId", "idempotencyKey");
CREATE INDEX IF NOT EXISTS "rj_webstudio_logical_rtl_css_f50_tenantId_deletedAt_updatedAt_idx"
    ON "rj_webstudio_logical_rtl_css_f50"("tenantId", "deletedAt", "updatedAt");

CREATE TABLE IF NOT EXISTS "rj_webstudio_batch10_audit_ledger" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "featureId" TEXT NOT NULL,
    "actorId" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "costUnits" INTEGER NOT NULL DEFAULT 1,
    "auditChecksum" TEXT NOT NULL,
    "prevChecksum" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "rj_webstudio_batch10_audit_ledger_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "rj_webstudio_batch10_audit_ledger_tenantId_featureId_createdAt_idx"
    ON "rj_webstudio_batch10_audit_ledger"("tenantId", "featureId", "createdAt");
