/* oxlint-disable unicorn/filename-case */
import type { ActionFunctionArgs, LoaderFunctionArgs } from "@remix-run/node";
import {
  getDefaultR22RebacAdapter,
  handleRebacHttpRequest,
} from "../../../../auth/rebac/index.js";

/**
 * Feature R05-F09 — R22 Authzed ReBAC & Tenant Isolation (Part of #1)
 * Canonical Owner: R22 | OWN-19 | THIN-ADAPTER ([SES-5])
 * Contract: contracts.auth.rebac.grpc.v1
 * Event: com.atelier.r05.r22_authzed_rebac_tenant_isolation.v1
 * Endpoint: /api/v2/rj_webstudio/r22-authzed-rebac-tenant-isolation
 *
 * AGENTS.md Public REST/SSE Exception:
 * This route intentionally exposes a public Web Standard REST + SSE endpoint
 * outside the internal tRPC builder router to support cross-service ReBAC
 * permission checks, fail-closed relationship writes, transactional outbox
 * replay (`rj_webstudio_reliability_incidents_f09`), and live SSE CloudEvents
 * streaming (`com.atelier.r05.r22_authzed_rebac_tenant_isolation.v1`).
 * Strict tenant isolation and IDOR denial (`OWN19_FORBIDDEN_TENANT_ACCESS`)
 * are enforced inside `handleRebacHttpRequest` and the `OWN-19` thin adapter.
 */

export const loader = async ({
  request,
}: LoaderFunctionArgs): Promise<Response> => {
  return handleRebacHttpRequest(request, getDefaultR22RebacAdapter());
};

export const action = async ({
  request,
}: ActionFunctionArgs): Promise<Response> => {
  return handleRebacHttpRequest(request, getDefaultR22RebacAdapter());
};
