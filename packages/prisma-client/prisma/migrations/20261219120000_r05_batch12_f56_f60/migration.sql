-- R05 Batch 12 (R05-F56..R05-F60) PostgreSQL Migration
CREATE TABLE IF NOT EXISTS "r05_scheduling_blocks_f56" (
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
  CONSTRAINT "r05_scheduling_blocks_f56_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "r05_scheduling_blocks_f56_tenant_id_idempotency_key_key" ON "r05_scheduling_blocks_f56"("tenant_id", "idempotency_key");
CREATE INDEX IF NOT EXISTS "r05_scheduling_blocks_f56_tenant_id_deleted_at_updated_at_idx" ON "r05_scheduling_blocks_f56"("tenant_id", "deleted_at", "updated_at");

CREATE TABLE IF NOT EXISTS "r05_native_forms_f57" (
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
  CONSTRAINT "r05_native_forms_f57_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "r05_native_forms_f57_tenant_id_idempotency_key_key" ON "r05_native_forms_f57"("tenant_id", "idempotency_key");
CREATE INDEX IF NOT EXISTS "r05_native_forms_f57_tenant_id_deleted_at_updated_at_idx" ON "r05_native_forms_f57"("tenant_id", "deleted_at", "updated_at");

CREATE TABLE IF NOT EXISTS "r05_json_ld_graphs_f58" (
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
  CONSTRAINT "r05_json_ld_graphs_f58_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "r05_json_ld_graphs_f58_tenant_id_idempotency_key_key" ON "r05_json_ld_graphs_f58"("tenant_id", "idempotency_key");
CREATE INDEX IF NOT EXISTS "r05_json_ld_graphs_f58_tenant_id_deleted_at_updated_at_idx" ON "r05_json_ld_graphs_f58"("tenant_id", "deleted_at", "updated_at");

CREATE TABLE IF NOT EXISTS "r05_geo_markdown_twins_f59" (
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
  CONSTRAINT "r05_geo_markdown_twins_f59_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "r05_geo_markdown_twins_f59_tenant_id_idempotency_key_key" ON "r05_geo_markdown_twins_f59"("tenant_id", "idempotency_key");
CREATE INDEX IF NOT EXISTS "r05_geo_markdown_twins_f59_tenant_id_deleted_at_updated_at_idx" ON "r05_geo_markdown_twins_f59"("tenant_id", "deleted_at", "updated_at");

CREATE TABLE IF NOT EXISTS "r05_wcag_auditor_f60" (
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
  CONSTRAINT "r05_wcag_auditor_f60_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "r05_wcag_auditor_f60_tenant_id_idempotency_key_key" ON "r05_wcag_auditor_f60"("tenant_id", "idempotency_key");
CREATE INDEX IF NOT EXISTS "r05_wcag_auditor_f60_tenant_id_deleted_at_updated_at_idx" ON "r05_wcag_auditor_f60"("tenant_id", "deleted_at", "updated_at");

CREATE TABLE IF NOT EXISTS "r05_batch12_audit_ledger" (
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
  CONSTRAINT "r05_batch12_audit_ledger_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "r05_batch12_audit_ledger_tenant_id_feature_id_created_at_idx" ON "r05_batch12_audit_ledger"("tenant_id", "feature_id", "created_at");
