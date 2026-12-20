import type { ActionFunctionArgs, LoaderFunctionArgs } from "@remix-run/node";
import {
  handleF40Action,
  handleF40Loader,
} from "../services/r05-batch8/f40-platform-integration.server";
import { getBatch8RuntimeDeps } from "../services/r05-batch8/runtime-composition.server";

export const loader = async ({ request }: LoaderFunctionArgs) =>
  handleF40Loader(request, getBatch8RuntimeDeps());

export const action = async ({ request }: ActionFunctionArgs) =>
  handleF40Action(request, getBatch8RuntimeDeps());
