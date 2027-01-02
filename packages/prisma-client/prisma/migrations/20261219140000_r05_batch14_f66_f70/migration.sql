-- R05 Batch 14 (R05-F66..R05-F70) PostgreSQL Migration
CREATE TABLE IF NOT EXISTS "r05_print_pdf_f66" (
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
  CONSTRAINT "r05_print_pdf_f66_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "r05_print_pdf_f66_tenant_id_idempotency_key_key" ON "r05_print_pdf_f66"("tenant_id", "idempotency_key");
CREATE INDEX IF NOT EXISTS "r05_print_pdf_f66_tenant_id_deleted_at_updated_at_idx" ON "r05_print_pdf_f66"("tenant_id", "deleted_at", "updated_at");

CREATE TABLE IF NOT EXISTS "r05_heatmap_overlay_f67" (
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
  CONSTRAINT "r05_heatmap_overlay_f67_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "r05_heatmap_overlay_f67_tenant_id_idempotency_key_key" ON "r05_heatmap_overlay_f67"("tenant_id", "idempotency_key");
CREATE INDEX IF NOT EXISTS "r05_heatmap_overlay_f67_tenant_id_deleted_at_updated_at_idx" ON "r05_heatmap_overlay_f67"("tenant_id", "deleted_at", "updated_at");

CREATE TABLE IF NOT EXISTS "r05_sovereign_export_f68" (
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
  CONSTRAINT "r05_sovereign_export_f68_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "r05_sovereign_export_f68_tenant_id_idempotency_key_key" ON "r05_sovereign_export_f68"("tenant_id", "idempotency_key");
CREATE INDEX IF NOT EXISTS "r05_sovereign_export_f68_tenant_id_deleted_at_updated_at_idx" ON "r05_sovereign_export_f68"("tenant_id", "deleted_at", "updated_at");

CREATE TABLE IF NOT EXISTS "r05_webgl_rive_canvas_f69" (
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
  CONSTRAINT "r05_webgl_rive_canvas_f69_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "r05_webgl_rive_canvas_f69_tenant_id_idempotency_key_key" ON "r05_webgl_rive_canvas_f69"("tenant_id", "idempotency_key");
CREATE INDEX IF NOT EXISTS "r05_webgl_rive_canvas_f69_tenant_id_deleted_at_updated_at_idx" ON "r05_webgl_rive_canvas_f69"("tenant_id", "deleted_at", "updated_at");

CREATE TABLE IF NOT EXISTS "r05_design_system_sync_f70" (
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
  CONSTRAINT "r05_design_system_sync_f70_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "r05_design_system_sync_f70_tenant_id_idempotency_key_key" ON "r05_design_system_sync_f70"("tenant_id", "idempotency_key");
CREATE INDEX IF NOT EXISTS "r05_design_system_sync_f70_tenant_id_deleted_at_updated_at_idx" ON "r05_design_system_sync_f70"("tenant_id", "deleted_at", "updated_at");

CREATE TABLE IF NOT EXISTS "r05_batch14_audit_ledger" (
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
  CONSTRAINT "r05_batch14_audit_ledger_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "r05_batch14_audit_ledger_tenant_id_feature_id_created_at_idx" ON "r05_batch14_audit_ledger"("tenant_id", "feature_id", "created_at");
