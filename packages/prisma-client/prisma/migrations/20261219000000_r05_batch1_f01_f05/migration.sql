-- R05 Batch 1 (R05-F01..R05-F05) Normalized State Tables & Immutable Audit Ledger
-- Idempotent PostgreSQL migration (safe for re-runs / zero-downtime rollout)

CREATE TABLE IF NOT EXISTS "rj_webstudio_core_f01_state_f01" (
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
    CONSTRAINT "rj_webstudio_core_f01_state_f01_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "rj_webstudio_core_f01_state_f01_tenant_id_idempotency_key_key"
    ON "rj_webstudio_core_f01_state_f01"("tenant_id", "idempotency_key");
CREATE INDEX IF NOT EXISTS "rj_webstudio_core_f01_state_f01_tenant_id_updated_at_idx"
    ON "rj_webstudio_core_f01_state_f01"("tenant_id", "updated_at");
CREATE INDEX IF NOT EXISTS "rj_webstudio_core_f01_state_f01_tenant_id_deleted_at_idx"
    ON "rj_webstudio_core_f01_state_f01"("tenant_id", "deleted_at");

CREATE TABLE IF NOT EXISTS "rj_webstudio_core_f02_state_f02" (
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
    CONSTRAINT "rj_webstudio_core_f02_state_f02_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "rj_webstudio_core_f02_state_f02_tenant_id_idempotency_key_key"
    ON "rj_webstudio_core_f02_state_f02"("tenant_id", "idempotency_key");
CREATE INDEX IF NOT EXISTS "rj_webstudio_core_f02_state_f02_tenant_id_updated_at_idx"
    ON "rj_webstudio_core_f02_state_f02"("tenant_id", "updated_at");
CREATE INDEX IF NOT EXISTS "rj_webstudio_core_f02_state_f02_tenant_id_deleted_at_idx"
    ON "rj_webstudio_core_f02_state_f02"("tenant_id", "deleted_at");

CREATE TABLE IF NOT EXISTS "rj_webstudio_core_f03_state_f03" (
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
    CONSTRAINT "rj_webstudio_core_f03_state_f03_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "rj_webstudio_core_f03_state_f03_tenant_id_idempotency_key_key"
    ON "rj_webstudio_core_f03_state_f03"("tenant_id", "idempotency_key");
CREATE INDEX IF NOT EXISTS "rj_webstudio_core_f03_state_f03_tenant_id_updated_at_idx"
    ON "rj_webstudio_core_f03_state_f03"("tenant_id", "updated_at");
CREATE INDEX IF NOT EXISTS "rj_webstudio_core_f03_state_f03_tenant_id_deleted_at_idx"
    ON "rj_webstudio_core_f03_state_f03"("tenant_id", "deleted_at");

CREATE TABLE IF NOT EXISTS "rj_webstudio_core_f04_state_f04" (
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
    CONSTRAINT "rj_webstudio_core_f04_state_f04_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "rj_webstudio_core_f04_state_f04_tenant_id_idempotency_key_key"
    ON "rj_webstudio_core_f04_state_f04"("tenant_id", "idempotency_key");
CREATE INDEX IF NOT EXISTS "rj_webstudio_core_f04_state_f04_tenant_id_updated_at_idx"
    ON "rj_webstudio_core_f04_state_f04"("tenant_id", "updated_at");
CREATE INDEX IF NOT EXISTS "rj_webstudio_core_f04_state_f04_tenant_id_deleted_at_idx"
    ON "rj_webstudio_core_f04_state_f04"("tenant_id", "deleted_at");

CREATE TABLE IF NOT EXISTS "rj_webstudio_core_f05_state_f05" (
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
    CONSTRAINT "rj_webstudio_core_f05_state_f05_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "rj_webstudio_core_f05_state_f05_tenant_id_idempotency_key_key"
    ON "rj_webstudio_core_f05_state_f05"("tenant_id", "idempotency_key");
CREATE INDEX IF NOT EXISTS "rj_webstudio_core_f05_state_f05_tenant_id_updated_at_idx"
    ON "rj_webstudio_core_f05_state_f05"("tenant_id", "updated_at");
CREATE INDEX IF NOT EXISTS "rj_webstudio_core_f05_state_f05_tenant_id_deleted_at_idx"
    ON "rj_webstudio_core_f05_state_f05"("tenant_id", "deleted_at");

CREATE TABLE IF NOT EXISTS "rj_webstudio_batch1_audit_ledger" (
    "id" TEXT NOT NULL,
    "tenant_id" TEXT NOT NULL,
    "feature_id" TEXT NOT NULL,
    "actor_id" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "cost_units" INTEGER NOT NULL DEFAULT 1,
    "audit_checksum" TEXT NOT NULL,
    "prev_checksum" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "rj_webstudio_batch1_audit_ledger_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "rj_webstudio_batch1_audit_ledger_tenant_id_feature_id_created_at_idx"
    ON "rj_webstudio_batch1_audit_ledger"("tenant_id", "feature_id", "created_at");
