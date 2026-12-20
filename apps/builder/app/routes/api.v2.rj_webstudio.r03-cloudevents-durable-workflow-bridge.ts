import type { ActionFunctionArgs, LoaderFunctionArgs } from "@remix-run/node";
import {
  handleF13Action,
  handleF13Loader,
} from "../services/r05-batch3/f13-cloudevents-bridge.server";
import { getBatch3RuntimeDeps } from "../services/r05-batch3/runtime-composition.server";

export const loader = async ({
  request,
}: LoaderFunctionArgs): Promise<Response> =>
  handleF13Loader(request, getBatch3RuntimeDeps());

export const action = async ({
  request,
}: ActionFunctionArgs): Promise<Response> =>
  handleF13Action(request, getBatch3RuntimeDeps());
