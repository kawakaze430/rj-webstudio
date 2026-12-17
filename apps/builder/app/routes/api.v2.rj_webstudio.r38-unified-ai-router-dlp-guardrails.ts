import {
  createR38AiRouterAdapter,
  handleR38AiRouterRequest,
} from "../../../../ai/router/r38_unified_ai_router_dlp_guardrails_adapter";

/**
 * REST HTTP Resource Route Contract:
 * - Endpoint: /api/v2/rj_webstudio/r38-unified-ai-router-dlp-guardrails
 * - Contract: OWN-04 (`contracts.ai.router.openai.v1`)
 * - Ownership: THIN-ADAPTER (Owner: R38, [SES-5], reuse R05-E002)
 * - Methods:
 *   - GET: Lists or retrieves tenant-scoped `rj_webstudio_ai_routing_traces_f10` traces ([SES-1] ReBAC)
 *   - POST: Executes Pareto AI model routing + DLP scanning/redaction guardrails with idempotency & [SES-2] fallback
 */
const r38AiRouterAdapter = createR38AiRouterAdapter();

export const loader = async ({
  request,
}: {
  readonly request: Request;
}): Promise<Response> => {
  return handleR38AiRouterRequest(request, r38AiRouterAdapter);
};

export const action = async ({
  request,
}: {
  readonly request: Request;
}): Promise<Response> => {
  return handleR38AiRouterRequest(request, r38AiRouterAdapter);
};
