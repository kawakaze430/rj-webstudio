/**
 * R05-F07 — Multi-Brand Theme Switcher (Owner: OWN-13, Contracts: contracts.design.tokens.dtcg.v1, contracts.ast.tagger.v1)
 *
 * AGENTS.md Public REST/SSE Exception:
 * This route intentionally exposes a Web Standard REST + Server-Sent Events (SSE)
 * CloudEvents 1.0 webhook and durable trigger endpoint at
 * `/api/v2/rj_webstudio/multi-brand-theme-switcher` (`com.atelier.r05.multi_brand_theme_switcher.v1`)
 * rather than an internal tRPC procedure, as required for external webhook ingestion,
 * `Idempotency-Key` header deduplication, and `text/event-stream` CloudEvents delivery.
 */

import type { ActionFunctionArgs, LoaderFunctionArgs } from "@remix-run/node";
import {
  createMultiBrandThemeSwitcherAdapter,
  handleMultiBrandThemeHttpRequest,
} from "../../../../core/multi-brand/index";

const adapter = createMultiBrandThemeSwitcherAdapter();

export const loader = async ({
  request,
}: LoaderFunctionArgs): Promise<Response> => {
  return handleMultiBrandThemeHttpRequest(request, adapter);
};

export const action = async ({
  request,
}: ActionFunctionArgs): Promise<Response> => {
  return handleMultiBrandThemeHttpRequest(request, adapter);
};
