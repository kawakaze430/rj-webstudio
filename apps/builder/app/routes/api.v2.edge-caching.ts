import type { ActionFunctionArgs, LoaderFunctionArgs } from "@remix-run/node";
import {
  handleF21Action,
  handleF21Loader,
} from "../services/r05-batch5/f21-edge-caching.server";
import { getBatch5RuntimeDeps } from "../services/r05-batch5/runtime-composition.server";

export const loader = async ({ request }: LoaderFunctionArgs) =>
  handleF21Loader(request, getBatch5RuntimeDeps());

export const action = async ({ request }: ActionFunctionArgs) =>
  handleF21Action(request, getBatch5RuntimeDeps());
