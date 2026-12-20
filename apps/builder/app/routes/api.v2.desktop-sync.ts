import type { ActionFunctionArgs, LoaderFunctionArgs } from "@remix-run/node";
import {
  handleF39Action,
  handleF39Loader,
} from "../services/r05-batch8/f39-desktop-sync.server";
import { getBatch8RuntimeDeps } from "../services/r05-batch8/runtime-composition.server";

export const loader = async ({ request }: LoaderFunctionArgs) =>
  handleF39Loader(request, getBatch8RuntimeDeps());

export const action = async ({ request }: ActionFunctionArgs) =>
  handleF39Action(request, getBatch8RuntimeDeps());
