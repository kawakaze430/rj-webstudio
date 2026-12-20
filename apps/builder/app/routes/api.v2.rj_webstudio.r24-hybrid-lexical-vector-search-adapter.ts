import type { ActionFunctionArgs, LoaderFunctionArgs } from "@remix-run/node";
import {
  handleF14Action,
  handleF14Loader,
} from "../services/r05-batch3/f14-hybrid-search.server";
import { getBatch3RuntimeDeps } from "../services/r05-batch3/runtime-composition.server";

export const loader = async ({
  request,
}: LoaderFunctionArgs): Promise<Response> =>
  handleF14Loader(request, getBatch3RuntimeDeps());

export const action = async ({
  request,
}: ActionFunctionArgs): Promise<Response> =>
  handleF14Action(request, getBatch3RuntimeDeps());
