import type { ActionFunctionArgs, LoaderFunctionArgs } from "@remix-run/node";
import {
  handleF44Action,
  handleF44Loader,
} from "../services/r05-batch9/f44-dtcg-themes.server";
import { getBatch9RuntimeDeps } from "../services/r05-batch9/runtime-composition.server";

export const loader = async ({ request }: LoaderFunctionArgs) =>
  handleF44Loader(request, getBatch9RuntimeDeps());

export const action = async ({ request }: ActionFunctionArgs) =>
  handleF44Action(request, getBatch9RuntimeDeps());
