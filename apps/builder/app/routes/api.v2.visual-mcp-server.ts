import type { ActionFunctionArgs, LoaderFunctionArgs } from "@remix-run/node";
import {
  handleF73Action,
  handleF73Loader,
} from "~/services/r05-batch15/f73-visual-mcp-server.server";
import { getBatch15RuntimeDeps } from "~/services/r05-batch15/runtime-composition.server";

export const loader = async ({ request }: LoaderFunctionArgs) =>
  handleF73Loader(request, getBatch15RuntimeDeps());

export const action = async ({ request }: ActionFunctionArgs) =>
  handleF73Action(request, getBatch15RuntimeDeps());
