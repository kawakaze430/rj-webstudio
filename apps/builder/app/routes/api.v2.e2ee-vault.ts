import type { ActionFunctionArgs, LoaderFunctionArgs } from "@remix-run/node";
import {
  handleF18Action,
  handleF18Loader,
} from "../services/r05-batch4/f18-e2ee-vault.server";
import { getBatch4RuntimeDeps } from "../services/r05-batch4/runtime-composition.server";

export const loader = async ({
  request,
}: LoaderFunctionArgs): Promise<Response> =>
  handleF18Loader(request, getBatch4RuntimeDeps());

export const action = async ({
  request,
}: ActionFunctionArgs): Promise<Response> =>
  handleF18Action(request, getBatch4RuntimeDeps());
