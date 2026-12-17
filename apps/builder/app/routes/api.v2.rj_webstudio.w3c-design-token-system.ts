/**
 * Remix Public REST + SSE Route for R05-F01 (W3C Design Token System / OWN-13).
 *
 * AGENTS.md Public REST/SSE Exception:
 * - Consumer: External design-system clients, CI integrations, and SSE telemetry
 *   subscribers targeting `/api/v2/rj_webstudio/w3c-design-token-system` (FR02).
 * - HTTP Requirement: Public versioned REST endpoint with HTTP `Idempotency-Key`
 *   header handling and `text/event-stream` Server-Sent Events streaming for
 *   `com.atelier.r05.w3c_design_token_system.v1` events.
 * - Internal Builder, CLI, dashboard, and canvas JSON calls use the typed
 *   `w3cTokens.*` tRPC procedures instead of this public REST/SSE route.
 */

import type {
  ActionFunctionArgs,
  LoaderFunctionArgs,
} from "@remix-run/server-runtime";
import { handleW3cHttpRequest } from "../../../../core/w3c/http-sse-server";
import { createDefaultW3cAdapter } from "../../../../core/w3c/trpc-bridge";
import type { W3cDesignTokenSystemAdapter } from "../../../../core/w3c/w3c_design_token_system_adapter";

let sharedAdapter: W3cDesignTokenSystemAdapter | null = null;

const getSharedAdapter = (): W3cDesignTokenSystemAdapter => {
  if (!sharedAdapter) {
    sharedAdapter = createDefaultW3cAdapter();
  }
  return sharedAdapter;
};

export const loader = async ({ request }: LoaderFunctionArgs) => {
  return handleW3cHttpRequest(request, getSharedAdapter());
};

export const action = async ({ request }: ActionFunctionArgs) => {
  return handleW3cHttpRequest(request, getSharedAdapter());
};
