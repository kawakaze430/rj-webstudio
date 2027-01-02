import type { ActionFunctionArgs, LoaderFunctionArgs } from "@remix-run/node";
import {
  handleF10Action,
  handleF10Loader,
} from "../services/r05-batch2/f10-ai-router.server";
import { getBatch2RuntimeDeps } from "../services/r05-batch2/runtime-composition.server";

export const loader = async ({
  request,
}: LoaderFunctionArgs): Promise<Response> =>
  handleF10Loader(request, getBatch2RuntimeDeps());

export const action = async ({
  request,
}: ActionFunctionArgs): Promise<Response> =>
  handleF10Action(request, getBatch2RuntimeDeps());
