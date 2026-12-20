import type { ActionFunctionArgs, LoaderFunctionArgs } from "@remix-run/node";
import { buildNoStoreJsonResponse } from "../services/r05-auth-guard.server";
import { createF04HeadlessCmsHandlers } from "../services/r05-batch1/f04-headless-cms.server";
import { getBatch1RuntimeDeps } from "../services/r05-batch1/runtime-composition.server";

const getHandlers = () => {
  const deps = getBatch1RuntimeDeps();
  return createF04HeadlessCmsHandlers({
    repo: deps.repository,
    authDeps: deps.auth,
    circuitBreaker: deps.circuitBreaker,
    rateLimiter: deps.rateLimiter,
  });
};

export const loader = async ({
  request,
}: LoaderFunctionArgs): Promise<Response> => {
  const handlers = getHandlers();
  return handlers.handleGet(request);
};

export const action = async ({
  request,
}: ActionFunctionArgs): Promise<Response> => {
  const handlers = getHandlers();
  const method = request.method.toUpperCase();
  if (method === "POST") {
    return handlers.handlePost(request);
  }
  if (method === "PATCH" || method === "PUT") {
    return handlers.handlePatch(request);
  }
  if (method === "DELETE") {
    return handlers.handleDelete(request);
  }
  return buildNoStoreJsonResponse(
    {
      error: {
        code: "METHOD_NOT_ALLOWED",
        message: `HTTP method '${method}' is not supported on this endpoint.`,
      },
    },
    405
  );
};
