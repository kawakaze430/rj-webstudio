import type { ActionFunctionArgs, LoaderFunctionArgs } from "@remix-run/node";
import {
  handleF38Action,
  handleF38Loader,
} from "../services/r05-batch8/f38-web-workspace.server";
import { getBatch8RuntimeDeps } from "../services/r05-batch8/runtime-composition.server";

export const loader = async ({ request }: LoaderFunctionArgs) =>
  handleF38Loader(request, getBatch8RuntimeDeps());

export const action = async ({ request }: ActionFunctionArgs) =>
  handleF38Action(request, getBatch8RuntimeDeps());
