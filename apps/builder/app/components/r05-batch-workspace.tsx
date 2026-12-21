import { useCallback, useEffect, useRef, useState } from "react";
import { useLoaderData } from "@remix-run/react";
import { workspaceUrl } from "~/services/r05-access";
import type { loadR05Dashboard } from "~/services/r05-dashboard.server";

export interface R05WorkspaceFeatureConfig {
  readonly id: string;
  readonly title: string;
  readonly summary: string;
  readonly endpoint: string;
  readonly roadmapAlias: string;
  readonly samplePayload: Record<string, unknown>;
  readonly sampleUpdatePayload?: Record<string, unknown>;
}

export interface R05BatchWorkspaceProps {
  readonly batchNumber: number;
  readonly title: string;
  readonly subtitle: string;
  readonly features: readonly R05WorkspaceFeatureConfig[];
}

interface GenericR05Record {
  readonly id: string;
  readonly status?: string;
  readonly version?: number;
  readonly degraded?: boolean;
  readonly updatedAt?: string;
  readonly createdAt?: string;
  readonly [key: string]: unknown;
}

const TOTAL_BATCHES = 16;

const apiError = (data: unknown, status: number): string => {
  const error = (data as { error?: unknown } | null)?.error;
  if (typeof error === "string") {
    return error;
  }
  if (error && typeof error === "object") {
    if ("message" in error && typeof error.message === "string") {
      return error.message;
    }
    if ("code" in error && typeof error.code === "string") {
      return error.code.replaceAll("_", " ");
    }
  }
  return `The request failed (HTTP ${status}).`;
};

const extractRecordList = (data: unknown): readonly GenericR05Record[] => {
  if (!data || typeof data !== "object") {
    return [];
  }
  const obj = data as Record<string, unknown>;
  const candidates = [obj.items, obj.records, obj.data];
  for (const candidate of candidates) {
    if (Array.isArray(candidate)) {
      return candidate.filter(
        (item): item is GenericR05Record =>
          Boolean(item) &&
          typeof item === "object" &&
          typeof (item as Record<string, unknown>).id === "string"
      );
    }
  }
  return [];
};

const extractCircuitState = (data: unknown): "CLOSED" | "OPEN" => {
  if (!data || typeof data !== "object") {
    return "CLOSED";
  }
  const obj = data as Record<string, unknown>;
  if (obj.circuitState === "OPEN" || obj.degraded === true) {
    return "OPEN";
  }
  return "CLOSED";
};

export const R05BatchWorkspace = (props: R05BatchWorkspaceProps) => {
  const { workspaceId, available } = useLoaderData<typeof loadR05Dashboard>();
  const [selected, setSelected] = useState(props.features[0]?.id);
  return (
    <FeatureWorkspace
      {...props}
      key={`${workspaceId}:${selected}`}
      selected={selected}
      onSelect={setSelected}
      workspaceId={workspaceId}
      enabled={available.includes(selected)}
    />
  );
};

const FeatureWorkspace = ({
  batchNumber,
  title,
  subtitle,
  features,
  selected,
  onSelect,
  workspaceId,
  enabled,
}: R05BatchWorkspaceProps & {
  selected: string;
  onSelect: (id: string) => void;
  workspaceId: string;
  enabled: boolean;
}) => {
  const activeFeature = features.find((item) => item.id === selected);
  const endpoint = workspaceUrl(activeFeature?.endpoint ?? "", workspaceId);
  const [records, setRecords] = useState<readonly GenericR05Record[]>([]);
  const [circuitState, setCircuitState] = useState<"CLOSED" | "OPEN">("CLOSED");
  const [loading, setLoading] = useState<boolean>(false);
  const [submitting, setSubmitting] = useState<boolean>(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);

  const [createJson, setCreateJson] = useState<string>(() =>
    JSON.stringify(activeFeature?.samplePayload ?? {}, null, 2)
  );
  const [idempotencyKey, setIdempotencyKey] = useState("");

  const [inspectedRecord, setInspectedRecord] =
    useState<GenericR05Record | null>(null);
  const [editingRecord, setEditingRecord] = useState<GenericR05Record | null>(
    null
  );
  const [editJson, setEditJson] = useState<string>("");

  const [sseConnected, setSseConnected] = useState<boolean>(false);
  const [sseEvents, setSseEvents] = useState<readonly string[]>([]);
  const sseAbortRef = useRef<AbortController | null>(null);

  const listAbortRef = useRef<AbortController | null>(null);
  const loadRecords = useCallback(async (): Promise<void> => {
    if (!enabled) {
      return;
    }
    listAbortRef.current?.abort();
    const controller = new AbortController();
    listAbortRef.current = controller;
    setLoading(true);
    setErrorMsg(null);
    try {
      const response = await fetch(endpoint, {
        method: "GET",
        credentials: "same-origin",
        signal: controller.signal,
        headers: { accept: "application/json" },
      });
      const body: unknown = await response.json();
      if (controller.signal.aborted) {
        return;
      }
      if (!response.ok) {
        setErrorMsg(apiError(body, response.status));
        setRecords([]);
        return;
      }
      setRecords(extractRecordList(body));
      setCircuitState(extractCircuitState(body));
    } catch {
      if (!controller.signal.aborted) {
        setRecords([]);
        setErrorMsg("The records could not be loaded. Please retry.");
      }
    } finally {
      if (!controller.signal.aborted) {
        setLoading(false);
      }
    }
  }, [enabled, endpoint]);

  useEffect(() => {
    void loadRecords();
    return () => {
      listAbortRef.current?.abort();
      sseAbortRef.current?.abort();
    };
  }, [loadRecords]);

  const handleCreate = async (): Promise<void> => {
    if (!activeFeature || !enabled) {
      return;
    }
    let parsedPayload: unknown;
    try {
      parsedPayload = JSON.parse(createJson);
    } catch {
      setErrorMsg("Create payload must be valid JSON.");
      return;
    }

    setSubmitting(true);
    setErrorMsg(null);
    setStatusMsg(null);
    try {
      const headers: Record<string, string> = {
        "content-type": "application/json",
        accept: "application/json",
      };
      const key = idempotencyKey.trim() || crypto.randomUUID();
      setIdempotencyKey(key);
      headers["idempotency-key"] = key;
      const response = await fetch(endpoint, {
        method: "POST",
        credentials: "same-origin",
        headers,
        body: JSON.stringify(parsedPayload),
      });
      const body = (await response.json().catch(() => null)) as Record<
        string,
        unknown
      > | null;
      if (!response.ok) {
        setErrorMsg(apiError(body, response.status));
        return;
      }
      if (!body) {
        setErrorMsg("No receipt received. Retry with the same key.");
        return;
      }
      setIdempotencyKey("");
      setStatusMsg(
        body.idempotentReplay
          ? "Already processed. Reloading the latest records."
          : `Created ${activeFeature.id} record.`
      );
      const created = (body.record ?? body.item ?? body) as GenericR05Record;
      if (typeof created.id === "string") {
        setInspectedRecord(created);
      }
      await loadRecords();
    } catch (err) {
      setErrorMsg(
        err instanceof Error
          ? err.message
          : "Network error while creating record."
      );
    } finally {
      setSubmitting(false);
    }
  };

  const startEditing = (record: GenericR05Record): void => {
    setEditingRecord(record);
    const defaultUpdate = activeFeature?.sampleUpdatePayload ?? {
      ...activeFeature?.samplePayload,
      id: record.id,
      expectedVersion: record.version ?? 1,
    };
    const merged = {
      ...defaultUpdate,
      id: record.id,
      expectedVersion: record.version ?? 1,
    };
    setEditJson(JSON.stringify(merged, null, 2));
    setErrorMsg(null);
    setStatusMsg(null);
  };

  const handleUpdate = async (): Promise<void> => {
    if (!activeFeature || !editingRecord) {
      return;
    }
    let parsedPayload: Record<string, unknown>;
    try {
      parsedPayload = JSON.parse(editJson) as Record<string, unknown>;
    } catch {
      setErrorMsg("Update payload must be valid JSON.");
      return;
    }

    setSubmitting(true);
    setErrorMsg(null);
    setStatusMsg(null);
    try {
      const response = await fetch(
        `${endpoint}&id=${encodeURIComponent(editingRecord.id)}`,
        {
          method: "PUT",
          credentials: "same-origin",
          headers: {
            "content-type": "application/json",
            accept: "application/json",
          },
          body: JSON.stringify({
            ...parsedPayload,
            id: editingRecord.id,
            expectedVersion: editingRecord.version ?? 1,
          }),
        }
      );
      const body = (await response.json().catch(() => null)) as Record<
        string,
        unknown
      > | null;
      if (response.status === 409) {
        setErrorMsg(
          "This record changed. Reload it before editing again."
        );
        return;
      }
      if (!response.ok) {
        setErrorMsg(apiError(body, response.status));
        return;
      }
      setStatusMsg(
        `Updated record ${editingRecord.id} (HTTP ${String(response.status)}).`
      );
      setEditingRecord(null);
      await loadRecords();
    } catch (err) {
      setErrorMsg(
        err instanceof Error
          ? err.message
          : "Network error while updating record."
      );
    } finally {
      setSubmitting(false);
    }
  };

  const handleDelete = async (recordId: string): Promise<void> => {
    if (!activeFeature || !enabled) {
      return;
    }
    setSubmitting(true);
    setErrorMsg(null);
    setStatusMsg(null);
    try {
      const response = await fetch(
        `${endpoint}&id=${encodeURIComponent(recordId)}`,
        {
          method: "DELETE",
          credentials: "same-origin",
          headers: {
            "content-type": "application/json",
            accept: "application/json",
          },
          body: JSON.stringify({ id: recordId }),
        }
      );
      if (!response.ok) {
        const body = (await response.json().catch(() => null)) as {
          error?: string;
        } | null;
        setErrorMsg(apiError(body, response.status));
        return;
      }
      setStatusMsg(`Soft-deleted record ${recordId}.`);
      if (inspectedRecord?.id === recordId) {
        setInspectedRecord(null);
      }
      if (editingRecord?.id === recordId) {
        setEditingRecord(null);
      }
      await loadRecords();
    } catch (err) {
      setErrorMsg(
        err instanceof Error
          ? err.message
          : "Network error while deleting record."
      );
    } finally {
      setSubmitting(false);
    }
  };

  const toggleSseStream = async (): Promise<void> => {
    if (!activeFeature || !enabled) {
      return;
    }
    if (sseConnected) {
      sseAbortRef.current?.abort();
      sseAbortRef.current = null;
      setSseConnected(false);
      return;
    }
    const controller = new AbortController();
    sseAbortRef.current = controller;
    setSseConnected(true);
    setSseEvents((prev) => [
      `[${new Date().toISOString()}] Connecting to ${endpoint}&stream=sse ...`,
      ...prev.slice(0, 24),
    ]);
    try {
      const response = await fetch(`${endpoint}&stream=sse`, {
        method: "GET",
        credentials: "same-origin",
        headers: { accept: "text/event-stream" },
        signal: controller.signal,
      });
      if (!response.ok || !response.body) {
        setSseEvents((prev) => [
          `[${new Date().toISOString()}] SSE unavailable (HTTP ${String(response.status)})`,
          ...prev.slice(0, 24),
        ]);
        setSseConnected(false);
        return;
      }
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      while (true) {
        const chunk = await reader.read();
        if (chunk.done) {
          break;
        }
        const text = decoder.decode(chunk.value, { stream: true }).trim();
        if (text.length > 0) {
          setSseEvents((prev) => [
            `[${new Date().toISOString()}] ${text}`,
            ...prev.slice(0, 24),
          ]);
        }
      }
    } catch {
      if (!controller.signal.aborted) {
        setErrorMsg("The progress stream disconnected. Reconnect to retry.");
      }
    } finally {
      setSseConnected(false);
    }
  };

  if (!activeFeature) {
    return null;
  }

  return (
    <main
      style={{
        maxWidth: 1180,
        margin: "0 auto",
        padding: "24px 20px 64px",
        fontFamily: "system-ui, -apple-system, sans-serif",
        color: "#0f172a",
      }}
    >
      <nav
        aria-label="R05 Batch Navigation"
        style={{
          display: "flex",
          flexWrap: "wrap",
          gap: 8,
          marginBottom: 20,
          paddingBottom: 12,
          borderBottom: "1px solid #e2e8f0",
        }}
      >
        <a
          href={workspaceUrl("/dashboard/r05", workspaceId)}
          style={{
            padding: "4px 10px",
            borderRadius: 6,
            background: "#0f172a",
            color: "#ffffff",
            textDecoration: "none",
            fontSize: 12,
            fontWeight: 600,
          }}
        >
          R05 Hub
        </a>
        {Array.from({ length: TOTAL_BATCHES }, (_, idx) => {
          const num = idx + 1;
          const isCurrent = num === batchNumber;
          return (
            <a
              key={num}
              href={workspaceUrl(`/dashboard/r05-batch-${num}`, workspaceId)}
              style={{
                padding: "4px 10px",
                borderRadius: 6,
                background: isCurrent ? "#2563eb" : "#f1f5f9",
                color: isCurrent ? "#ffffff" : "#334155",
                textDecoration: "none",
                fontSize: 12,
                fontWeight: isCurrent ? 700 : 500,
              }}
            >
              Batch {num}
            </a>
          );
        })}
      </nav>

      <header style={{ marginBottom: 20 }}>
        <div
          style={{
            display: "flex",
            justifyContent: "space-between",
            alignItems: "center",
            flexWrap: "wrap",
            gap: 12,
          }}
        >
          <div>
            <h1 style={{ margin: 0, fontSize: 24 }}>{title}</h1>
            <p style={{ margin: "4px 0 0", color: "#475569", fontSize: 14 }}>
              {subtitle}
            </p>
          </div>
          <span
            style={{
              padding: "4px 10px",
              borderRadius: 999,
              fontSize: 12,
              fontWeight: 600,
              background: circuitState === "OPEN" ? "#fef3c7" : "#dcfce7",
              color: circuitState === "OPEN" ? "#92400e" : "#166534",
            }}
          >
            {enabled ? `Circuit breaker: ${circuitState}` : "Not installed"}
          </span>
        </div>
      </header>

      <section
        aria-label="Feature Tabs"
        style={{
          display: "flex",
          flexWrap: "wrap",
          gap: 8,
          marginBottom: 20,
        }}
      >
        {features.map((feature) => {
          const active = feature.id === activeFeature.id;
          return (
            <button
              key={feature.id}
              type="button"
              aria-pressed={active}
              disabled={submitting}
              onClick={() => onSelect(feature.id)}
              style={{
                padding: "8px 12px",
                borderRadius: 8,
                border: active ? "1px solid #2563eb" : "1px solid #cbd5e1",
                background: active ? "#eff6ff" : "#ffffff",
                color: active ? "#1d4ed8" : "#1e293b",
                cursor: "pointer",
                textAlign: "left",
                fontSize: 13,
                fontWeight: active ? 700 : 500,
              }}
            >
              {feature.id}: {feature.title}
            </button>
          );
        })}
      </section>

      {!enabled && (
        <p role="status">
          {activeFeature.title} is not installed in this deployment. No data has
          been requested.
        </p>
      )}
      {errorMsg ? (
        <div
          role="alert"
          style={{
            padding: 12,
            marginBottom: 16,
            borderRadius: 8,
            background: "#fef2f2",
            border: "1px solid #fecaca",
            color: "#991b1b",
            fontSize: 13,
          }}
        >
          {errorMsg}
        </div>
      ) : null}

      {statusMsg ? (
        <div
          role="status"
          style={{
            padding: 12,
            marginBottom: 16,
            borderRadius: 8,
            background: "#f0fdf4",
            border: "1px solid #bbf7d0",
            color: "#166534",
            fontSize: 13,
          }}
        >
          {statusMsg}
        </div>
      ) : null}

      <div
        style={{
          display: enabled ? "grid" : "none",
          gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 360px), 1fr))",
          gap: 20,
          alignItems: "start",
        }}
      >
        <section
          style={{
            border: "1px solid #e2e8f0",
            borderRadius: 10,
            padding: 16,
            background: "#ffffff",
          }}
        >
          <h2 style={{ margin: "0 0 6px", fontSize: 17 }}>
            {activeFeature.id} — {activeFeature.title}
          </h2>
          <p style={{ margin: "0 0 10px", fontSize: 13, color: "#475569" }}>
            {activeFeature.summary}
          </p>
          <div style={{ fontSize: 12, color: "#64748b", marginBottom: 12 }}>
            <div>
              <strong>Endpoint:</strong> <code>{activeFeature.endpoint}</code>
            </div>
            <div>
              <strong>Alias:</strong> <code>{activeFeature.roadmapAlias}</code>
            </div>
          </div>

          <label
            htmlFor="r05-idempotency-key"
            style={{
              display: "block",
              fontSize: 12,
              fontWeight: 600,
              marginBottom: 4,
            }}
          >
            Idempotency key (reuse for retries)
          </label>
          <input
            id="r05-idempotency-key"
            type="text"
            value={idempotencyKey}
            onChange={(e) => setIdempotencyKey(e.target.value)}
            placeholder="Generated when you submit"
            maxLength={200}
            style={{
              width: "100%",
              boxSizing: "border-box",
              padding: "6px 8px",
              marginBottom: 12,
              borderRadius: 6,
              border: "1px solid #cbd5e1",
              fontSize: 13,
            }}
          />

          <label
            htmlFor="r05-create-json"
            style={{
              display: "block",
              fontSize: 12,
              fontWeight: 600,
              marginBottom: 4,
            }}
          >
            POST JSON Payload
          </label>
          <textarea
            id="r05-create-json"
            rows={12}
            value={createJson}
            onChange={(e) => setCreateJson(e.target.value)}
            style={{
              width: "100%",
              boxSizing: "border-box",
              fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace",
              fontSize: 12,
              padding: 10,
              borderRadius: 6,
              border: "1px solid #cbd5e1",
              marginBottom: 12,
            }}
          />

          <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
            <button
              type="button"
              disabled={submitting}
              onClick={() => void handleCreate()}
              style={{
                padding: "8px 14px",
                borderRadius: 6,
                border: "none",
                background: "#2563eb",
                color: "#ffffff",
                fontWeight: 600,
                cursor: submitting ? "not-allowed" : "pointer",
                fontSize: 13,
              }}
            >
              {submitting ? "Submitting..." : "Create Record (POST)"}
            </button>
            <button
              type="button"
              onClick={() =>
                setCreateJson(
                  JSON.stringify(activeFeature.samplePayload, null, 2)
                )
              }
              style={{
                padding: "8px 12px",
                borderRadius: 6,
                border: "1px solid #cbd5e1",
                background: "#f8fafc",
                color: "#334155",
                cursor: "pointer",
                fontSize: 13,
              }}
            >
              Reset Sample
            </button>
            <button
              type="button"
              onClick={() => void loadRecords()}
              style={{
                padding: "8px 12px",
                borderRadius: 6,
                border: "1px solid #cbd5e1",
                background: "#ffffff",
                color: "#334155",
                cursor: "pointer",
                fontSize: 13,
              }}
            >
              Refresh
            </button>
            <button
              type="button"
              onClick={() => void toggleSseStream()}
              style={{
                padding: "8px 12px",
                borderRadius: 6,
                border: "1px solid #cbd5e1",
                background: sseConnected ? "#fee2e2" : "#ecfeff",
                color: sseConnected ? "#991b1b" : "#155e75",
                cursor: "pointer",
                fontSize: 13,
                fontWeight: 600,
              }}
            >
              {sseConnected ? "Disconnect SSE" : "Connect SSE Stream"}
            </button>
          </div>
        </section>

        <section
          style={{
            border: "1px solid #e2e8f0",
            borderRadius: 10,
            padding: 16,
            background: "#ffffff",
          }}
        >
          <h2 style={{ margin: "0 0 12px", fontSize: 17 }}>
            Persisted Tenant Records ({records.length})
          </h2>

          {loading ? (
            <p style={{ color: "#64748b", fontSize: 13 }}>Loading records...</p>
          ) : records.length === 0 ? (
            <p style={{ color: "#64748b", fontSize: 13 }}>
              No active records yet for {activeFeature.id}. Use the POST editor
              on the left to create one.
            </p>
          ) : (
            <ul
              style={{
                listStyle: "none",
                padding: 0,
                margin: 0,
                display: "flex",
                flexDirection: "column",
                gap: 10,
              }}
            >
              {records.map((rec) => (
                <li
                  key={rec.id}
                  style={{
                    border: "1px solid #e2e8f0",
                    borderRadius: 8,
                    padding: 12,
                    background: "#f8fafc",
                  }}
                >
                  <div
                    style={{
                      display: "flex",
                      justifyContent: "space-between",
                      alignItems: "center",
                      gap: 8,
                      flexWrap: "wrap",
                    }}
                  >
                    <div>
                      <code style={{ fontSize: 12, fontWeight: 700 }}>
                        {rec.id}
                      </code>
                      <span
                        style={{
                          marginLeft: 8,
                          fontSize: 11,
                          padding: "2px 6px",
                          borderRadius: 4,
                          background: "#e2e8f0",
                        }}
                      >
                        v{String(rec.version ?? 1)}
                      </span>
                      {rec.status ? (
                        <span
                          style={{
                            marginLeft: 6,
                            fontSize: 11,
                            padding: "2px 6px",
                            borderRadius: 4,
                            background: "#dbeafe",
                            color: "#1e40af",
                          }}
                        >
                          {rec.status}
                        </span>
                      ) : null}
                      {rec.degraded ? (
                        <span
                          style={{
                            marginLeft: 6,
                            fontSize: 11,
                            padding: "2px 6px",
                            borderRadius: 4,
                            background: "#fef3c7",
                            color: "#92400e",
                          }}
                        >
                          DEGRADED
                        </span>
                      ) : null}
                    </div>
                    <div style={{ display: "flex", gap: 6 }}>
                      <button
                        type="button"
                        onClick={() => setInspectedRecord(rec)}
                        style={{
                          padding: "4px 8px",
                          borderRadius: 5,
                          border: "1px solid #cbd5e1",
                          background: "#ffffff",
                          fontSize: 12,
                          cursor: "pointer",
                        }}
                      >
                        Inspect
                      </button>
                      <button
                        type="button"
                        onClick={() => startEditing(rec)}
                        style={{
                          padding: "4px 8px",
                          borderRadius: 5,
                          border: "1px solid #93c5fd",
                          background: "#eff6ff",
                          color: "#1d4ed8",
                          fontSize: 12,
                          cursor: "pointer",
                        }}
                      >
                        Edit (PUT)
                      </button>
                      <button
                        type="button"
                        disabled={submitting}
                        onClick={() => void handleDelete(rec.id)}
                        style={{
                          padding: "4px 8px",
                          borderRadius: 5,
                          border: "1px solid #fca5a5",
                          background: "#fef2f2",
                          color: "#b91c1c",
                          fontSize: 12,
                          cursor: "pointer",
                        }}
                      >
                        Delete
                      </button>
                    </div>
                  </div>
                </li>
              ))}
            </ul>
          )}

          {editingRecord ? (
            <div
              style={{
                marginTop: 16,
                padding: 12,
                borderRadius: 8,
                border: "1px solid #93c5fd",
                background: "#eff6ff",
              }}
            >
              <h3 style={{ margin: "0 0 8px", fontSize: 14 }}>
                Update Record {editingRecord.id} (PUT with expectedVersion=
                {String(editingRecord.version ?? 1)})
              </h3>
              <textarea
                rows={8}
                value={editJson}
                onChange={(e) => setEditJson(e.target.value)}
                style={{
                  width: "100%",
                  boxSizing: "border-box",
                  fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace",
                  fontSize: 12,
                  padding: 8,
                  borderRadius: 6,
                  border: "1px solid #93c5fd",
                  marginBottom: 8,
                }}
              />
              <div style={{ display: "flex", gap: 8 }}>
                <button
                  type="button"
                  disabled={submitting}
                  onClick={() => void handleUpdate()}
                  style={{
                    padding: "6px 12px",
                    borderRadius: 6,
                    border: "none",
                    background: "#1d4ed8",
                    color: "#ffffff",
                    fontSize: 12,
                    fontWeight: 600,
                    cursor: "pointer",
                  }}
                >
                  Save Update (PUT)
                </button>
                <button
                  type="button"
                  onClick={() => setEditingRecord(null)}
                  style={{
                    padding: "6px 12px",
                    borderRadius: 6,
                    border: "1px solid #cbd5e1",
                    background: "#ffffff",
                    fontSize: 12,
                    cursor: "pointer",
                  }}
                >
                  Cancel
                </button>
              </div>
            </div>
          ) : null}

          {inspectedRecord ? (
            <div
              style={{
                marginTop: 16,
                padding: 12,
                borderRadius: 8,
                border: "1px solid #cbd5e1",
                background: "#0f172a",
                color: "#e2e8f0",
              }}
            >
              <div
                style={{
                  display: "flex",
                  justifyContent: "space-between",
                  alignItems: "center",
                  marginBottom: 8,
                }}
              >
                <strong style={{ fontSize: 13 }}>
                  Artifact &amp; CloudEvent Inspector — {inspectedRecord.id}
                </strong>
                <button
                  type="button"
                  onClick={() => setInspectedRecord(null)}
                  style={{
                    padding: "2px 8px",
                    borderRadius: 4,
                    border: "1px solid #475569",
                    background: "transparent",
                    color: "#cbd5e1",
                    fontSize: 11,
                    cursor: "pointer",
                  }}
                >
                  Close
                </button>
              </div>
              <pre
                style={{
                  margin: 0,
                  fontSize: 11,
                  overflowX: "auto",
                  maxHeight: 280,
                }}
              >
                {JSON.stringify(inspectedRecord, null, 2)}
              </pre>
            </div>
          ) : null}

          {sseEvents.length > 0 ? (
            <div
              style={{
                marginTop: 16,
                padding: 12,
                borderRadius: 8,
                border: "1px solid #a5f3fc",
                background: "#ecfeff",
              }}
            >
              <strong style={{ fontSize: 13, color: "#155e75" }}>
                Live SSE Stream Log
              </strong>
              <pre
                style={{
                  margin: "6px 0 0",
                  fontSize: 11,
                  maxHeight: 160,
                  overflowY: "auto",
                  whiteSpace: "pre-wrap",
                }}
              >
                {sseEvents.join("\n")}
              </pre>
            </div>
          ) : null}
        </section>
      </div>
    </main>
  );
};
