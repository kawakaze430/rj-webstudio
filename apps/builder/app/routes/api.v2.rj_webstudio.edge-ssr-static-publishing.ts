import type { ActionFunctionArgs, LoaderFunctionArgs } from "@remix-run/node";
import {
  EdgeSsrStaticPublishingAdapter,
  EdgeSsrStaticPublishingService,
  handleEdgePublishHttpRequest,
} from "../../../../core/edge/index";

/**
 * AGENTS.md Public REST/SSE Transport Exception:
 * Consumer: External edge CDN workers, static site publishers, and browser/CLI
 * SSE delta subscribers consuming `com.atelier.r05.edge_ssr_static_publishing.v1`.
 * HTTP Requirement: Requires standard REST snapshot manifest endpoints with
 * ETag/SHA-256 content digests (`GET ?id=`, `GET ?sinceClock=`, `POST`) and
 * long-lived Server-Sent Events (`text/event-stream`) delta streaming, which
 * are outside internal tRPC JSON query/mutation procedures.
 */
const edgePublishingService = new EdgeSsrStaticPublishingService();
const edgePublishingAdapter = new EdgeSsrStaticPublishingAdapter(
  edgePublishingService
);

export const loader = async ({
  request,
}: LoaderFunctionArgs): Promise<Response> => {
  return handleEdgePublishHttpRequest(request, edgePublishingAdapter);
};

export const action = async ({
  request,
}: ActionFunctionArgs): Promise<Response> => {
  return handleEdgePublishHttpRequest(request, edgePublishingAdapter);
};
