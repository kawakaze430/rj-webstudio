import type { ActionFunctionArgs, LoaderFunctionArgs } from "@remix-run/node";
import {
  createCwvOptimizerAdapter,
  handleCwvOptimizerHttpRequest,
} from "../../../../core/core/index";

/**
 * AGENTS.md Public REST/SSE Transport Exception:
 * - Consumer: External/public Atelier R05 Core Web Vitals Optimizer API consumers,
 *   automated CI performance gates, and live optimization progress monitors.
 * - HTTP Requirement: Established public REST cursor pagination contract and
 *   `text/event-stream` Server-Sent Events (SSE) progress streaming at
 *   `/api/v2/rj_webstudio/core-web-vitals-optimizer`.
 */
const cwvOptimizerAdapter = createCwvOptimizerAdapter();

export const loader = async ({
  request,
}: LoaderFunctionArgs): Promise<Response> => {
  return handleCwvOptimizerHttpRequest(request, cwvOptimizerAdapter);
};

export const action = async ({
  request,
}: ActionFunctionArgs): Promise<Response> => {
  return handleCwvOptimizerHttpRequest(request, cwvOptimizerAdapter);
};
