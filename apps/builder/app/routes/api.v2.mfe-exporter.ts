import type { ActionFunctionArgs, LoaderFunctionArgs } from "@remix-run/node";
import {
  handleF08Action,
  handleF08Loader,
} from "../services/r05-batch2/f08-mfe-exporter.server";
import { getBatch2RuntimeDeps } from "../services/r05-batch2/runtime-composition.server";

export const loader = async ({
  request,
}: LoaderFunctionArgs): Promise<Response> =>
  handleF08Loader(request, getBatch2RuntimeDeps());

export const action = async ({
  request,
}: ActionFunctionArgs): Promise<Response> =>
  handleF08Action(request, getBatch2RuntimeDeps());
