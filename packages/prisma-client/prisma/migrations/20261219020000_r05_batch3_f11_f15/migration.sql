-- R05 Batch 3 (R05-F11..R05-F15) Normalized State Tables & Immutable Audit Ledger
-- Idempotent PostgreSQL migration (safe for re-runs / zero-downtime rollout)

CREATE TABLE IF NOT EXISTS "rj_webstudio_telemetry_slo_windows_f11" (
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
    CONSTRAINT "rj_webstudio_telemetry_slo_windows_f11_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "rj_webstudio_telemetry_slo_windows_f11_tenant_id_idempotency_key_key"
    ON "rj_webstudio_telemetry_slo_windows_f11"("tenant_id", "idempotency_key");
CREATE INDEX IF NOT EXISTS "rj_webstudio_telemetry_slo_windows_f11_tenant_id_updated_at_idx"
    ON "rj_webstudio_telemetry_slo_windows_f11"("tenant_id", "updated_at");
CREATE INDEX IF NOT EXISTS "rj_webstudio_telemetry_slo_windows_f11_tenant_id_deleted_at_idx"
    ON "rj_webstudio_telemetry_slo_windows_f11"("tenant_id", "deleted_at");

CREATE TABLE IF NOT EXISTS "rj_webstudio_mcp_tool_invocations_f12" (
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
    CONSTRAINT "rj_webstudio_mcp_tool_invocations_f12_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "rj_webstudio_mcp_tool_invocations_f12_tenant_id_idempotency_key_key"
    ON "rj_webstudio_mcp_tool_invocations_f12"("tenant_id", "idempotency_key");
CREATE INDEX IF NOT EXISTS "rj_webstudio_mcp_tool_invocations_f12_tenant_id_updated_at_idx"
    ON "rj_webstudio_mcp_tool_invocations_f12"("tenant_id", "updated_at");
CREATE INDEX IF NOT EXISTS "rj_webstudio_mcp_tool_invocations_f12_tenant_id_deleted_at_idx"
    ON "rj_webstudio_mcp_tool_invocations_f12"("tenant_id", "deleted_at");

CREATE TABLE IF NOT EXISTS "rj_webstudio_cloudevents_outbox_f13" (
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
    CONSTRAINT "rj_webstudio_cloudevents_outbox_f13_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "rj_webstudio_cloudevents_outbox_f13_tenant_id_idempotency_key_key"
    ON "rj_webstudio_cloudevents_outbox_f13"("tenant_id", "idempotency_key");
CREATE INDEX IF NOT EXISTS "rj_webstudio_cloudevents_outbox_f13_tenant_id_updated_at_idx"
    ON "rj_webstudio_cloudevents_outbox_f13"("tenant_id", "updated_at");
CREATE INDEX IF NOT EXISTS "rj_webstudio_cloudevents_outbox_f13_tenant_id_deleted_at_idx"
    ON "rj_webstudio_cloudevents_outbox_f13"("tenant_id", "deleted_at");

CREATE TABLE IF NOT EXISTS "rj_webstudio_search_sync_checkpoints_f14" (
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
    CONSTRAINT "rj_webstudio_search_sync_checkpoints_f14_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "rj_webstudio_search_sync_checkpoints_f14_tenant_id_idempotency_key_key"
    ON "rj_webstudio_search_sync_checkpoints_f14"("tenant_id", "idempotency_key");
CREATE INDEX IF NOT EXISTS "rj_webstudio_search_sync_checkpoints_f14_tenant_id_updated_at_idx"
    ON "rj_webstudio_search_sync_checkpoints_f14"("tenant_id", "updated_at");
CREATE INDEX IF NOT EXISTS "rj_webstudio_search_sync_checkpoints_f14_tenant_id_deleted_at_idx"
    ON "rj_webstudio_search_sync_checkpoints_f14"("tenant_id", "deleted_at");

CREATE TABLE IF NOT EXISTS "rj_webstudio_ci_quality_snapshots_f15" (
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
    CONSTRAINT "rj_webstudio_ci_quality_snapshots_f15_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "rj_webstudio_ci_quality_snapshots_f15_tenant_id_idempotency_key_key"
    ON "rj_webstudio_ci_quality_snapshots_f15"("tenant_id", "idempotency_key");
CREATE INDEX IF NOT EXISTS "rj_webstudio_ci_quality_snapshots_f15_tenant_id_updated_at_idx"
    ON "rj_webstudio_ci_quality_snapshots_f15"("tenant_id", "updated_at");
CREATE INDEX IF NOT EXISTS "rj_webstudio_ci_quality_snapshots_f15_tenant_id_deleted_at_idx"
    ON "rj_webstudio_ci_quality_snapshots_f15"("tenant_id", "deleted_at");

CREATE TABLE IF NOT EXISTS "rj_webstudio_batch3_audit_ledger" (
    "id" TEXT NOT NULL,
    "tenant_id" TEXT NOT NULL,
    "feature_id" TEXT NOT NULL,
    "actor_id" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "cost_units" INTEGER NOT NULL DEFAULT 1,
    "audit_checksum" TEXT NOT NULL,
    "prev_checksum" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "rj_webstudio_batch3_audit_ledger_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "rj_webstudio_batch3_audit_ledger_tenant_id_feature_id_created_at_idx"
    ON "rj_webstudio_batch3_audit_ledger"("tenant_id", "feature_id", "created_at");
