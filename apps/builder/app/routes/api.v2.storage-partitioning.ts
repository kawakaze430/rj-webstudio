import type { ActionFunctionArgs, LoaderFunctionArgs } from "@remix-run/node";
import {
  handleF17Action,
  handleF17Loader,
} from "../services/r05-batch4/f17-storage-partitioning.server";
import { getBatch4RuntimeDeps } from "../services/r05-batch4/runtime-composition.server";

export const loader = async ({
  request,
}: LoaderFunctionArgs): Promise<Response> =>
  handleF17Loader(request, getBatch4RuntimeDeps());

export const action = async ({
  request,
}: ActionFunctionArgs): Promise<Response> =>
  handleF17Action(request, getBatch4RuntimeDeps());
