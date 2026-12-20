import type { ActionFunctionArgs, LoaderFunctionArgs } from "@remix-run/node";
import {
  handleF15Action,
  handleF15Loader,
} from "../services/r05-batch3/f15-ci-quality-gate.server";
import { getBatch3RuntimeDeps } from "../services/r05-batch3/runtime-composition.server";

export const loader = async ({
  request,
}: LoaderFunctionArgs): Promise<Response> =>
  handleF15Loader(request, getBatch3RuntimeDeps());

export const action = async ({
  request,
}: ActionFunctionArgs): Promise<Response> =>
  handleF15Action(request, getBatch3RuntimeDeps());
