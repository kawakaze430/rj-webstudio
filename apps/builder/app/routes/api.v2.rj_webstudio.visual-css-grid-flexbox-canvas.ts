/* oxlint-disable unicorn/filename-case */
/**
 * Remix Route: /api/v2/rj_webstudio/visual-css-grid-flexbox-canvas
 * Feature: R05-F02 — Visual CSS Grid/Flexbox Canvas (Owner: OWN-13)
 *
 * AGENTS.md Public REST/SSE Exception:
 * This route intentionally exposes a versioned public REST + Server-Sent Events
 * (SSE) endpoint outside tRPC so clients can consume zero-copy layout streaming
 * (`com.atelier.r05.visual_css_grid_flexbox_canvas.v1`) and standard
 * `Idempotency-Key` semantics via Web Standard Request/Response handlers.
 */
import type { ActionFunctionArgs, LoaderFunctionArgs } from "@remix-run/node";
import {
  createDefaultVisualCanvasAdapter,
  handleVisualCanvasHttpRequest,
} from "../../../../core/visual/index";

const visualCanvasAdapter = createDefaultVisualCanvasAdapter();

export const loader = async ({
  request,
}: LoaderFunctionArgs): Promise<Response> => {
  return handleVisualCanvasHttpRequest(request, visualCanvasAdapter);
};

export const action = async ({
  request,
}: ActionFunctionArgs): Promise<Response> => {
  return handleVisualCanvasHttpRequest(request, visualCanvasAdapter);
};
