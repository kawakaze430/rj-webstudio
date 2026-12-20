-- R05 Batch 16 (R05-F76..R05-F80) PostgreSQL Migration
CREATE TABLE IF NOT EXISTS "r05_legacy_importer_v2_f76" (
  "id" TEXT NOT NULL,
  "tenant_id" TEXT NOT NULL,
  "idempotency_key" TEXT NOT NULL,
  "status" TEXT NOT NULL,
  "version" INTEGER NOT NULL DEFAULT 1,
  "payload_json" JSONB NOT NULL,
  "extra_meta_json" JSONB,
  "audit_checksum" TEXT NOT NULL,
  "degraded" BOOLEAN NOT NULL DEFAULT false,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL,
  "deleted_at" TIMESTAMP(3),
  CONSTRAINT "r05_legacy_importer_v2_f76_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "r05_legacy_importer_v2_f76_tenant_id_idempotency_key_key" ON "r05_legacy_importer_v2_f76"("tenant_id", "idempotency_key");
CREATE INDEX IF NOT EXISTS "r05_legacy_importer_v2_f76_tenant_id_deleted_at_updated_at_idx" ON "r05_legacy_importer_v2_f76"("tenant_id", "deleted_at", "updated_at");

CREATE TABLE IF NOT EXISTS "r05_edge_personalization_f77" (
  "id" TEXT NOT NULL,
  "tenant_id" TEXT NOT NULL,
  "idempotency_key" TEXT NOT NULL,
  "status" TEXT NOT NULL,
  "version" INTEGER NOT NULL DEFAULT 1,
  "payload_json" JSONB NOT NULL,
  "extra_meta_json" JSONB,
  "audit_checksum" TEXT NOT NULL,
  "degraded" BOOLEAN NOT NULL DEFAULT false,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL,
  "deleted_at" TIMESTAMP(3),
  CONSTRAINT "r05_edge_personalization_f77_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "r05_edge_personalization_f77_tenant_id_idempotency_key_key" ON "r05_edge_personalization_f77"("tenant_id", "idempotency_key");
CREATE INDEX IF NOT EXISTS "r05_edge_personalization_f77_tenant_id_deleted_at_updated_at_idx" ON "r05_edge_personalization_f77"("tenant_id", "deleted_at", "updated_at");

CREATE TABLE IF NOT EXISTS "r05_brand_evolution_f78" (
  "id" TEXT NOT NULL,
  "tenant_id" TEXT NOT NULL,
  "idempotency_key" TEXT NOT NULL,
  "status" TEXT NOT NULL,
  "version" INTEGER NOT NULL DEFAULT 1,
  "payload_json" JSONB NOT NULL,
  "extra_meta_json" JSONB,
  "audit_checksum" TEXT NOT NULL,
  "degraded" BOOLEAN NOT NULL DEFAULT false,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL,
  "deleted_at" TIMESTAMP(3),
  CONSTRAINT "r05_brand_evolution_f78_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "r05_brand_evolution_f78_tenant_id_idempotency_key_key" ON "r05_brand_evolution_f78"("tenant_id", "idempotency_key");
CREATE INDEX IF NOT EXISTS "r05_brand_evolution_f78_tenant_id_deleted_at_updated_at_idx" ON "r05_brand_evolution_f78"("tenant_id", "deleted_at", "updated_at");

CREATE TABLE IF NOT EXISTS "r05_open_weight_ai_strategy_f79" (
  "id" TEXT NOT NULL,
  "tenant_id" TEXT NOT NULL,
  "idempotency_key" TEXT NOT NULL,
  "status" TEXT NOT NULL,
  "version" INTEGER NOT NULL DEFAULT 1,
  "payload_json" JSONB NOT NULL,
  "extra_meta_json" JSONB,
  "audit_checksum" TEXT NOT NULL,
  "degraded" BOOLEAN NOT NULL DEFAULT false,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL,
  "deleted_at" TIMESTAMP(3),
  CONSTRAINT "r05_open_weight_ai_strategy_f79_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "r05_open_weight_ai_strategy_f79_tenant_id_idempotency_key_key" ON "r05_open_weight_ai_strategy_f79"("tenant_id", "idempotency_key");
CREATE INDEX IF NOT EXISTS "r05_open_weight_ai_strategy_f79_tenant_id_deleted_at_updated_at_idx" ON "r05_open_weight_ai_strategy_f79"("tenant_id", "deleted_at", "updated_at");

CREATE TABLE IF NOT EXISTS "r05_autonomous_nl_exec_f80" (
  "id" TEXT NOT NULL,
  "tenant_id" TEXT NOT NULL,
  "idempotency_key" TEXT NOT NULL,
  "status" TEXT NOT NULL,
  "version" INTEGER NOT NULL DEFAULT 1,
  "payload_json" JSONB NOT NULL,
  "extra_meta_json" JSONB,
  "audit_checksum" TEXT NOT NULL,
  "degraded" BOOLEAN NOT NULL DEFAULT false,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL,
  "deleted_at" TIMESTAMP(3),
  CONSTRAINT "r05_autonomous_nl_exec_f80_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "r05_autonomous_nl_exec_f80_tenant_id_idempotency_key_key" ON "r05_autonomous_nl_exec_f80"("tenant_id", "idempotency_key");
CREATE INDEX IF NOT EXISTS "r05_autonomous_nl_exec_f80_tenant_id_deleted_at_updated_at_idx" ON "r05_autonomous_nl_exec_f80"("tenant_id", "deleted_at", "updated_at");

CREATE TABLE IF NOT EXISTS "r05_batch16_audit_ledger" (
  "id" TEXT NOT NULL,
  "tenant_id" TEXT NOT NULL,
  "feature_id" TEXT NOT NULL,
  "actor_id" TEXT NOT NULL,
  "action" TEXT NOT NULL,
  "entity_id" TEXT NOT NULL,
  "prev_hash" TEXT NOT NULL,
  "entry_hash" TEXT NOT NULL,
  "detail_json" JSONB NOT NULL,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "r05_batch16_audit_ledger_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "r05_batch16_audit_ledger_tenant_id_feature_id_created_at_idx" ON "r05_batch16_audit_ledger"("tenant_id", "feature_id", "created_at");
