import type { ActionFunctionArgs, LoaderFunctionArgs } from "@remix-run/node";
import {
  createEmbeddableExporterAdapter,
  handleEmbeddableExporterHttpRequest,
} from "../../../../core/embeddable/index";

/**
 * AGENTS.md Public REST / SSE Exception (R05-F08 / OWN-13):
 * While internal builder mutations default to tRPC / Remix-only form actions,
 * `/api/v2/rj_webstudio/embeddable-micro-frontend-exporter` is an explicitly
 * authorized public versioned REST + Server-Sent Events (SSE) API surface for
 * the Embeddable Micro-Frontend Exporter Typed SDK and sandboxed IPC/ABI runtime.
 * All requests are strictly enforced by the OWN-13 ReBAC tenant guard ([SES-1]),
 * resilience envelope ([SES-2]), and CloudEvent telemetry ([SES-3]).
 */

const exporterAdapter = createEmbeddableExporterAdapter();

export const loader = async ({
  request,
}: LoaderFunctionArgs): Promise<Response> => {
  return handleEmbeddableExporterHttpRequest(request, exporterAdapter);
};

export const action = async ({
  request,
}: ActionFunctionArgs): Promise<Response> => {
  return handleEmbeddableExporterHttpRequest(request, exporterAdapter);
};
