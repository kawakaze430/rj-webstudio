import type { ActionFunctionArgs, LoaderFunctionArgs } from "@remix-run/node";
import {
  handleF45Action,
  handleF45Loader,
} from "../services/r05-batch9/f45-figma-tailwind-sync.server";
import { getBatch9RuntimeDeps } from "../services/r05-batch9/runtime-composition.server";

export const loader = async ({ request }: LoaderFunctionArgs) =>
  handleF45Loader(request, getBatch9RuntimeDeps());

export const action = async ({ request }: ActionFunctionArgs) =>
  handleF45Action(request, getBatch9RuntimeDeps());
