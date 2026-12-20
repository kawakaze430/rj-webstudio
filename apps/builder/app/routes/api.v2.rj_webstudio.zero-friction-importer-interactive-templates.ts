import type { ActionFunctionArgs, LoaderFunctionArgs } from "@remix-run/node";
import {
  handleF19Action,
  handleF19Loader,
} from "../services/r05-batch4/f19-zero-friction-importer.server";
import { getBatch4RuntimeDeps } from "../services/r05-batch4/runtime-composition.server";

export const loader = async ({
  request,
}: LoaderFunctionArgs): Promise<Response> =>
  handleF19Loader(request, getBatch4RuntimeDeps());

export const action = async ({
  request,
}: ActionFunctionArgs): Promise<Response> =>
  handleF19Action(request, getBatch4RuntimeDeps());
