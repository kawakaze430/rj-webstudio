import type { ActionFunctionArgs, LoaderFunctionArgs } from "@remix-run/node";
import {
  handleF12Action,
  handleF12Loader,
} from "../services/r05-batch3/f12-mcp-gateway.server";
import { getBatch3RuntimeDeps } from "../services/r05-batch3/runtime-composition.server";

export const loader = async ({
  request,
}: LoaderFunctionArgs): Promise<Response> =>
  handleF12Loader(request, getBatch3RuntimeDeps());

export const action = async ({
  request,
}: ActionFunctionArgs): Promise<Response> =>
  handleF12Action(request, getBatch3RuntimeDeps());
