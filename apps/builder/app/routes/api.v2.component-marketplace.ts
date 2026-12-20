import type { ActionFunctionArgs, LoaderFunctionArgs } from "@remix-run/node";
import { buildNoStoreJsonResponse } from "../services/r05-auth-guard.server";
import { createF05ComponentMarketplaceHandlers } from "../services/r05-batch1/f05-component-marketplace.server";
import { getBatch1RuntimeDeps } from "../services/r05-batch1/runtime-composition.server";

const getHandlers = () => {
  const deps = getBatch1RuntimeDeps();
  return createF05ComponentMarketplaceHandlers({
    ...deps.auth,
    repository: deps.repository,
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
        message: "Supported methods: GET, POST, PATCH, PUT, DELETE.",
      },
    },
    405
  );
};
