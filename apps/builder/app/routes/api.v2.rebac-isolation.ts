import type { ActionFunctionArgs, LoaderFunctionArgs } from "@remix-run/node";
import {
  handleF09Action,
  handleF09Loader,
} from "../services/r05-batch2/f09-rebac-isolation.server";
import { getBatch2RuntimeDeps } from "../services/r05-batch2/runtime-composition.server";

export const loader = async ({
  request,
}: LoaderFunctionArgs): Promise<Response> =>
  handleF09Loader(request, getBatch2RuntimeDeps());

export const action = async ({
  request,
}: ActionFunctionArgs): Promise<Response> =>
  handleF09Action(request, getBatch2RuntimeDeps());
