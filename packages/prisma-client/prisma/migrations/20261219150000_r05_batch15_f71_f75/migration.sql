-- R05 Batch 15 (R05-F71..R05-F75) PostgreSQL Migration
CREATE TABLE IF NOT EXISTS "r05_redirect_manager_f71" (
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
  CONSTRAINT "r05_redirect_manager_f71_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "r05_redirect_manager_f71_tenant_id_idempotency_key_key" ON "r05_redirect_manager_f71"("tenant_id", "idempotency_key");
CREATE INDEX IF NOT EXISTS "r05_redirect_manager_f71_tenant_id_deleted_at_updated_at_idx" ON "r05_redirect_manager_f71"("tenant_id", "deleted_at", "updated_at");

CREATE TABLE IF NOT EXISTS "r05_visual_diff_gate_f72" (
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
  CONSTRAINT "r05_visual_diff_gate_f72_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "r05_visual_diff_gate_f72_tenant_id_idempotency_key_key" ON "r05_visual_diff_gate_f72"("tenant_id", "idempotency_key");
CREATE INDEX IF NOT EXISTS "r05_visual_diff_gate_f72_tenant_id_deleted_at_updated_at_idx" ON "r05_visual_diff_gate_f72"("tenant_id", "deleted_at", "updated_at");

CREATE TABLE IF NOT EXISTS "r05_visual_mcp_server_f73" (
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
  CONSTRAINT "r05_visual_mcp_server_f73_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "r05_visual_mcp_server_f73_tenant_id_idempotency_key_key" ON "r05_visual_mcp_server_f73"("tenant_id", "idempotency_key");
CREATE INDEX IF NOT EXISTS "r05_visual_mcp_server_f73_tenant_id_deleted_at_updated_at_idx" ON "r05_visual_mcp_server_f73"("tenant_id", "deleted_at", "updated_at");

CREATE TABLE IF NOT EXISTS "r05_white_label_agency_f74" (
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
  CONSTRAINT "r05_white_label_agency_f74_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "r05_white_label_agency_f74_tenant_id_idempotency_key_key" ON "r05_white_label_agency_f74"("tenant_id", "idempotency_key");
CREATE INDEX IF NOT EXISTS "r05_white_label_agency_f74_tenant_id_deleted_at_updated_at_idx" ON "r05_white_label_agency_f74"("tenant_id", "deleted_at", "updated_at");

CREATE TABLE IF NOT EXISTS "r05_encrypted_preview_f75" (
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
  CONSTRAINT "r05_encrypted_preview_f75_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "r05_encrypted_preview_f75_tenant_id_idempotency_key_key" ON "r05_encrypted_preview_f75"("tenant_id", "idempotency_key");
CREATE INDEX IF NOT EXISTS "r05_encrypted_preview_f75_tenant_id_deleted_at_updated_at_idx" ON "r05_encrypted_preview_f75"("tenant_id", "deleted_at", "updated_at");

CREATE TABLE IF NOT EXISTS "r05_batch15_audit_ledger" (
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
  CONSTRAINT "r05_batch15_audit_ledger_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "r05_batch15_audit_ledger_tenant_id_feature_id_created_at_idx" ON "r05_batch15_audit_ledger"("tenant_id", "feature_id", "created_at");
