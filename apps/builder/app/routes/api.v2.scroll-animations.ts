import type { ActionFunctionArgs, LoaderFunctionArgs } from "@remix-run/node";
import {
  handleF43Action,
  handleF43Loader,
} from "../services/r05-batch9/f43-scroll-animations.server";
import { getBatch9RuntimeDeps } from "../services/r05-batch9/runtime-composition.server";

export const loader = async ({ request }: LoaderFunctionArgs) =>
  handleF43Loader(request, getBatch9RuntimeDeps());

export const action = async ({ request }: ActionFunctionArgs) =>
  handleF43Action(request, getBatch9RuntimeDeps());
