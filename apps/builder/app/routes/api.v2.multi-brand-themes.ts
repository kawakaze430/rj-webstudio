import type { ActionFunctionArgs, LoaderFunctionArgs } from "@remix-run/node";
import {
  handleF07Action,
  handleF07Loader,
} from "../services/r05-batch2/f07-multi-brand-themes.server";
import { getBatch2RuntimeDeps } from "../services/r05-batch2/runtime-composition.server";

export const loader = async ({ request }: LoaderFunctionArgs) =>
  handleF07Loader(request, getBatch2RuntimeDeps());

export const action = async ({ request }: ActionFunctionArgs) =>
  handleF07Action(request, getBatch2RuntimeDeps());
