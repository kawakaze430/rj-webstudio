import type { ActionFunctionArgs, LoaderFunctionArgs } from "@remix-run/node";
import {
  handleF53Action,
  handleF53Loader,
} from "../services/r05-batch11/f53-code-island-slots.server";
import { getBatch11RuntimeDeps } from "../services/r05-batch11/runtime-composition.server";

export const loader = async ({ request }: LoaderFunctionArgs) =>
  handleF53Loader(request, getBatch11RuntimeDeps());

export const action = async ({ request }: ActionFunctionArgs) =>
  handleF53Action(request, getBatch11RuntimeDeps());
