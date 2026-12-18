/**
 * AGENTS.md Public REST / SSE Transport Exception — Feature R05-F04 (OWN-13)
 *
 * Consumer: External headless CMS platforms (Contentful, Sanity, Strapi,
 * Hygraph, custom GraphQL endpoints), external webhook receivers, and public
 * REST JSON-Schema / Server-Sent Events (SSE) clients invoking
 * `/api/v2/rj_webstudio/headless-cms-graphql-binding`.
 *
 * HTTP Requirement: This endpoint implements an established public HTTP
 * contract requiring standard REST JSON-Schema request/response semantics,
 * `Idempotency-Key` header handling, and `text/event-stream` SSE streaming for
 * `com.atelier.r05.headless_cms_graphql_binding.v1`, which cannot be served
 * over internal tRPC procedures.
 */
import type { ActionFunctionArgs, LoaderFunctionArgs } from "@remix-run/node";
import {
  handleHeadlessCmsHttpRequest,
  HeadlessCmsGraphQlBindingAdapter,
  HeadlessCmsGraphQlBindingService,
} from "../../../../core/headless/index";

const sharedService = new HeadlessCmsGraphQlBindingService();
const sharedAdapter = new HeadlessCmsGraphQlBindingAdapter({
  service: sharedService,
});

export const loader = async ({
  request,
}: LoaderFunctionArgs): Promise<Response> => {
  return handleHeadlessCmsHttpRequest(request, sharedAdapter);
};

export const action = async ({
  request,
}: ActionFunctionArgs): Promise<Response> => {
  return handleHeadlessCmsHttpRequest(request, sharedAdapter);
};
