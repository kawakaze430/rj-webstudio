import type { ActionFunctionArgs, LoaderFunctionArgs } from "@remix-run/node";
import {
  handleF20Action,
  handleF20Loader,
} from "../services/r05-batch4/f20-billing-metering.server";
import { getBatch4RuntimeDeps } from "../services/r05-batch4/runtime-composition.server";

export const loader = async ({
  request,
}: LoaderFunctionArgs): Promise<Response> =>
  handleF20Loader(request, getBatch4RuntimeDeps());

export const action = async ({
  request,
}: ActionFunctionArgs): Promise<Response> =>
  handleF20Action(request, getBatch4RuntimeDeps());
