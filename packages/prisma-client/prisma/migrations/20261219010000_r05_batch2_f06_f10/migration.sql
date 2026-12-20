-- R05 Batch 2 (R05-F06..R05-F10) Normalized State Tables & Immutable Audit Ledger
-- Idempotent PostgreSQL migration (safe for re-runs / zero-downtime rollout)

CREATE TABLE IF NOT EXISTS "rj_webstudio_core_f06_state_f06" (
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
    CONSTRAINT "rj_webstudio_core_f06_state_f06_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "rj_webstudio_core_f06_state_f06_tenant_id_idempotency_key_key"
    ON "rj_webstudio_core_f06_state_f06"("tenant_id", "idempotency_key");
CREATE INDEX IF NOT EXISTS "rj_webstudio_core_f06_state_f06_tenant_id_updated_at_idx"
    ON "rj_webstudio_core_f06_state_f06"("tenant_id", "updated_at");
CREATE INDEX IF NOT EXISTS "rj_webstudio_core_f06_state_f06_tenant_id_deleted_at_idx"
    ON "rj_webstudio_core_f06_state_f06"("tenant_id", "deleted_at");

CREATE TABLE IF NOT EXISTS "rj_webstudio_core_f07_state_f07" (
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
    CONSTRAINT "rj_webstudio_core_f07_state_f07_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "rj_webstudio_core_f07_state_f07_tenant_id_idempotency_key_key"
    ON "rj_webstudio_core_f07_state_f07"("tenant_id", "idempotency_key");
CREATE INDEX IF NOT EXISTS "rj_webstudio_core_f07_state_f07_tenant_id_updated_at_idx"
    ON "rj_webstudio_core_f07_state_f07"("tenant_id", "updated_at");
CREATE INDEX IF NOT EXISTS "rj_webstudio_core_f07_state_f07_tenant_id_deleted_at_idx"
    ON "rj_webstudio_core_f07_state_f07"("tenant_id", "deleted_at");

CREATE TABLE IF NOT EXISTS "rj_webstudio_core_f08_state_f08" (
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
    CONSTRAINT "rj_webstudio_core_f08_state_f08_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "rj_webstudio_core_f08_state_f08_tenant_id_idempotency_key_key"
    ON "rj_webstudio_core_f08_state_f08"("tenant_id", "idempotency_key");
CREATE INDEX IF NOT EXISTS "rj_webstudio_core_f08_state_f08_tenant_id_updated_at_idx"
    ON "rj_webstudio_core_f08_state_f08"("tenant_id", "updated_at");
CREATE INDEX IF NOT EXISTS "rj_webstudio_core_f08_state_f08_tenant_id_deleted_at_idx"
    ON "rj_webstudio_core_f08_state_f08"("tenant_id", "deleted_at");

CREATE TABLE IF NOT EXISTS "rj_webstudio_reliability_incidents_f09" (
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
    CONSTRAINT "rj_webstudio_reliability_incidents_f09_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "rj_webstudio_reliability_incidents_f09_tenant_id_idempotency_key_key"
    ON "rj_webstudio_reliability_incidents_f09"("tenant_id", "idempotency_key");
CREATE INDEX IF NOT EXISTS "rj_webstudio_reliability_incidents_f09_tenant_id_updated_at_idx"
    ON "rj_webstudio_reliability_incidents_f09"("tenant_id", "updated_at");
CREATE INDEX IF NOT EXISTS "rj_webstudio_reliability_incidents_f09_tenant_id_deleted_at_idx"
    ON "rj_webstudio_reliability_incidents_f09"("tenant_id", "deleted_at");

CREATE TABLE IF NOT EXISTS "rj_webstudio_ai_routing_traces_f10" (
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
    CONSTRAINT "rj_webstudio_ai_routing_traces_f10_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "rj_webstudio_ai_routing_traces_f10_tenant_id_idempotency_key_key"
    ON "rj_webstudio_ai_routing_traces_f10"("tenant_id", "idempotency_key");
CREATE INDEX IF NOT EXISTS "rj_webstudio_ai_routing_traces_f10_tenant_id_updated_at_idx"
    ON "rj_webstudio_ai_routing_traces_f10"("tenant_id", "updated_at");
CREATE INDEX IF NOT EXISTS "rj_webstudio_ai_routing_traces_f10_tenant_id_deleted_at_idx"
    ON "rj_webstudio_ai_routing_traces_f10"("tenant_id", "deleted_at");

CREATE TABLE IF NOT EXISTS "rj_webstudio_batch2_audit_ledger" (
    "id" TEXT NOT NULL,
    "tenant_id" TEXT NOT NULL,
    "feature_id" TEXT NOT NULL,
    "actor_id" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "cost_units" INTEGER NOT NULL DEFAULT 1,
    "audit_checksum" TEXT NOT NULL,
    "prev_checksum" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "rj_webstudio_batch2_audit_ledger_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "rj_webstudio_batch2_audit_ledger_tenant_id_feature_id_created_at_idx"
    ON "rj_webstudio_batch2_audit_ledger"("tenant_id", "feature_id", "created_at");
