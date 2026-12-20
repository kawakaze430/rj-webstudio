-- R05 Batch 13 (R05-F61..R05-F65) PostgreSQL Migration
CREATE TABLE IF NOT EXISTS "r05_subgrid_masonry_f61" (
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
  CONSTRAINT "r05_subgrid_masonry_f61_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "r05_subgrid_masonry_f61_tenant_id_idempotency_key_key" ON "r05_subgrid_masonry_f61"("tenant_id", "idempotency_key");
CREATE INDEX IF NOT EXISTS "r05_subgrid_masonry_f61_tenant_id_deleted_at_updated_at_idx" ON "r05_subgrid_masonry_f61"("tenant_id", "deleted_at", "updated_at");

CREATE TABLE IF NOT EXISTS "r05_federated_cms_f62" (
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
  CONSTRAINT "r05_federated_cms_f62_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "r05_federated_cms_f62_tenant_id_idempotency_key_key" ON "r05_federated_cms_f62"("tenant_id", "idempotency_key");
CREATE INDEX IF NOT EXISTS "r05_federated_cms_f62_tenant_id_deleted_at_updated_at_idx" ON "r05_federated_cms_f62"("tenant_id", "deleted_at", "updated_at");

CREATE TABLE IF NOT EXISTS "r05_pseo_matrix_f63" (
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
  CONSTRAINT "r05_pseo_matrix_f63_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "r05_pseo_matrix_f63_tenant_id_idempotency_key_key" ON "r05_pseo_matrix_f63"("tenant_id", "idempotency_key");
CREATE INDEX IF NOT EXISTS "r05_pseo_matrix_f63_tenant_id_deleted_at_updated_at_idx" ON "r05_pseo_matrix_f63"("tenant_id", "deleted_at", "updated_at");

CREATE TABLE IF NOT EXISTS "r05_headless_commerce_f64" (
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
  CONSTRAINT "r05_headless_commerce_f64_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "r05_headless_commerce_f64_tenant_id_idempotency_key_key" ON "r05_headless_commerce_f64"("tenant_id", "idempotency_key");
CREATE INDEX IF NOT EXISTS "r05_headless_commerce_f64_tenant_id_deleted_at_updated_at_idx" ON "r05_headless_commerce_f64"("tenant_id", "deleted_at", "updated_at");

CREATE TABLE IF NOT EXISTS "r05_campaign_microsite_f65" (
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
  CONSTRAINT "r05_campaign_microsite_f65_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "r05_campaign_microsite_f65_tenant_id_idempotency_key_key" ON "r05_campaign_microsite_f65"("tenant_id", "idempotency_key");
CREATE INDEX IF NOT EXISTS "r05_campaign_microsite_f65_tenant_id_deleted_at_updated_at_idx" ON "r05_campaign_microsite_f65"("tenant_id", "deleted_at", "updated_at");

CREATE TABLE IF NOT EXISTS "r05_batch13_audit_ledger" (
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
  CONSTRAINT "r05_batch13_audit_ledger_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "r05_batch13_audit_ledger_tenant_id_feature_id_created_at_idx" ON "r05_batch13_audit_ledger"("tenant_id", "feature_id", "created_at");
