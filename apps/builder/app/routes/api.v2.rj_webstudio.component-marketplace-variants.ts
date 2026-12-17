/**
 * AGENTS.md Public REST / SSE Transport Exception — Feature R05-F05 (OWN-13)
 *
 * Consumer: External Component Marketplace publishers, Admin Governance CLI,
 * and SSE progress subscribers consuming `/api/v2/rj_webstudio/component-marketplace-variants`.
 *
 * HTTP Requirement: Exposes an established public/admin RESTful contract with
 * `Idempotency-Key` header deduplication, ReBAC tenant headers, and Server-Sent
 * Events (`Accept: text/event-stream` / `?stream=1`) streaming progress frames
 * for `com.atelier.r05.component_marketplace_variants.v1`, which cannot be
 * carried over internal Builder tRPC JSON procedures.
 */
import type { ActionFunctionArgs, LoaderFunctionArgs } from "@remix-run/node";
import {
  ComponentMarketplaceVariantsAdapter,
  handleComponentMarketplaceHttpRequest,
} from "../../../../core/component/index";

const marketplaceAdapter = new ComponentMarketplaceVariantsAdapter();

export const loader = async ({
  request,
}: LoaderFunctionArgs): Promise<Response> => {
  return handleComponentMarketplaceHttpRequest(request, marketplaceAdapter);
};

export const action = async ({
  request,
}: ActionFunctionArgs): Promise<Response> => {
  return handleComponentMarketplaceHttpRequest(request, marketplaceAdapter);
};
