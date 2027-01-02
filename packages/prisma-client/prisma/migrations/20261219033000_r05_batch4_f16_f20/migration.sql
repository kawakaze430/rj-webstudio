-- R05 Batch 4 (R05-F16..R05-F20) Idempotent PostgreSQL Migration

CREATE TABLE IF NOT EXISTS "rj_webstudio_api_key_grants_f16" (
  "id" TEXT NOT NULL,
  "tenant_id" TEXT NOT NULL,
  "idempotency_key" TEXT NOT NULL,
  "status" TEXT NOT NULL,
  "version" INTEGER NOT NULL DEFAULT 1,
  "payload_json" JSONB NOT NULL,
  "extra_meta_json" JSONB,
  "audit_checksum" TEXT NOT NULL,
  "degraded" BOOLEAN NOT NULL DEFAULT false,
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "deleted_at" TIMESTAMPTZ(3),
  CONSTRAINT "rj_webstudio_api_key_grants_f16_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "rj_webstudio_api_key_grants_f16_tenant_idem_key" ON "rj_webstudio_api_key_grants_f16" ("tenant_id", "idempotency_key");
CREATE INDEX IF NOT EXISTS "rj_webstudio_api_key_grants_f16_tenant_updated_idx" ON "rj_webstudio_api_key_grants_f16" ("tenant_id", "updated_at");
CREATE INDEX IF NOT EXISTS "rj_webstudio_api_key_grants_f16_tenant_deleted_idx" ON "rj_webstudio_api_key_grants_f16" ("tenant_id", "deleted_at");

CREATE TABLE IF NOT EXISTS "rj_webstudio_storage_partition_catalog_f17" (
  "id" TEXT NOT NULL,
  "tenant_id" TEXT NOT NULL,
  "idempotency_key" TEXT NOT NULL,
  "status" TEXT NOT NULL,
  "version" INTEGER NOT NULL DEFAULT 1,
  "payload_json" JSONB NOT NULL,
  "extra_meta_json" JSONB,
  "audit_checksum" TEXT NOT NULL,
  "degraded" BOOLEAN NOT NULL DEFAULT false,
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "deleted_at" TIMESTAMPTZ(3),
  CONSTRAINT "rj_webstudio_storage_partition_catalog_f17_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "rj_webstudio_storage_partition_catalog_f17_tenant_idem_key" ON "rj_webstudio_storage_partition_catalog_f17" ("tenant_id", "idempotency_key");
CREATE INDEX IF NOT EXISTS "rj_webstudio_storage_partition_catalog_f17_tenant_updated_idx" ON "rj_webstudio_storage_partition_catalog_f17" ("tenant_id", "updated_at");
CREATE INDEX IF NOT EXISTS "rj_webstudio_storage_partition_catalog_f17_tenant_deleted_idx" ON "rj_webstudio_storage_partition_catalog_f17" ("tenant_id", "deleted_at");

CREATE TABLE IF NOT EXISTS "rj_webstudio_security_audit_ledger_f18" (
  "id" TEXT NOT NULL,
  "tenant_id" TEXT NOT NULL,
  "idempotency_key" TEXT NOT NULL,
  "status" TEXT NOT NULL,
  "version" INTEGER NOT NULL DEFAULT 1,
  "payload_json" JSONB NOT NULL,
  "extra_meta_json" JSONB,
  "audit_checksum" TEXT NOT NULL,
  "degraded" BOOLEAN NOT NULL DEFAULT false,
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "deleted_at" TIMESTAMPTZ(3),
  CONSTRAINT "rj_webstudio_security_audit_ledger_f18_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "rj_webstudio_security_audit_ledger_f18_tenant_idem_key" ON "rj_webstudio_security_audit_ledger_f18" ("tenant_id", "idempotency_key");
CREATE INDEX IF NOT EXISTS "rj_webstudio_security_audit_ledger_f18_tenant_updated_idx" ON "rj_webstudio_security_audit_ledger_f18" ("tenant_id", "updated_at");
CREATE INDEX IF NOT EXISTS "rj_webstudio_security_audit_ledger_f18_tenant_deleted_idx" ON "rj_webstudio_security_audit_ledger_f18" ("tenant_id", "deleted_at");

CREATE TABLE IF NOT EXISTS "rj_webstudio_onboarding_progress_f19" (
  "id" TEXT NOT NULL,
  "tenant_id" TEXT NOT NULL,
  "idempotency_key" TEXT NOT NULL,
  "status" TEXT NOT NULL,
  "version" INTEGER NOT NULL DEFAULT 1,
  "payload_json" JSONB NOT NULL,
  "extra_meta_json" JSONB,
  "audit_checksum" TEXT NOT NULL,
  "degraded" BOOLEAN NOT NULL DEFAULT false,
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "deleted_at" TIMESTAMPTZ(3),
  CONSTRAINT "rj_webstudio_onboarding_progress_f19_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "rj_webstudio_onboarding_progress_f19_tenant_idem_key" ON "rj_webstudio_onboarding_progress_f19" ("tenant_id", "idempotency_key");
CREATE INDEX IF NOT EXISTS "rj_webstudio_onboarding_progress_f19_tenant_updated_idx" ON "rj_webstudio_onboarding_progress_f19" ("tenant_id", "updated_at");
CREATE INDEX IF NOT EXISTS "rj_webstudio_onboarding_progress_f19_tenant_deleted_idx" ON "rj_webstudio_onboarding_progress_f19" ("tenant_id", "deleted_at");

CREATE TABLE IF NOT EXISTS "rj_webstudio_billing_entitlements_f20" (
  "id" TEXT NOT NULL,
  "tenant_id" TEXT NOT NULL,
  "idempotency_key" TEXT NOT NULL,
  "status" TEXT NOT NULL,
  "version" INTEGER NOT NULL DEFAULT 1,
  "payload_json" JSONB NOT NULL,
  "extra_meta_json" JSONB,
  "audit_checksum" TEXT NOT NULL,
  "degraded" BOOLEAN NOT NULL DEFAULT false,
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "deleted_at" TIMESTAMPTZ(3),
  CONSTRAINT "rj_webstudio_billing_entitlements_f20_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "rj_webstudio_billing_entitlements_f20_tenant_idem_key" ON "rj_webstudio_billing_entitlements_f20" ("tenant_id", "idempotency_key");
CREATE INDEX IF NOT EXISTS "rj_webstudio_billing_entitlements_f20_tenant_updated_idx" ON "rj_webstudio_billing_entitlements_f20" ("tenant_id", "updated_at");
CREATE INDEX IF NOT EXISTS "rj_webstudio_billing_entitlements_f20_tenant_deleted_idx" ON "rj_webstudio_billing_entitlements_f20" ("tenant_id", "deleted_at");

CREATE TABLE IF NOT EXISTS "rj_webstudio_batch4_audit_ledger" (
  "id" TEXT NOT NULL,
  "tenant_id" TEXT NOT NULL,
  "feature_id" TEXT NOT NULL,
  "actor_id" TEXT NOT NULL,
  "action" TEXT NOT NULL,
  "cost_units" INTEGER NOT NULL DEFAULT 1,
  "audit_checksum" TEXT NOT NULL,
  "prev_checksum" TEXT NOT NULL,
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "rj_webstudio_batch4_audit_ledger_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "rj_webstudio_batch4_audit_ledger_tenant_feature_idx" ON "rj_webstudio_batch4_audit_ledger" ("tenant_id", "feature_id", "created_at");
