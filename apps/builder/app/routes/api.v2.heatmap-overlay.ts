import type { ActionFunctionArgs, LoaderFunctionArgs } from "@remix-run/node";
import {
  handleF67Action,
  handleF67Loader,
} from "~/services/r05-batch14/f67-heatmap-overlay.server";
import { getBatch14RuntimeDeps } from "~/services/r05-batch14/runtime-composition.server";

export const loader = async ({ request }: LoaderFunctionArgs) =>
  handleF67Loader(request, getBatch14RuntimeDeps());

export const action = async ({ request }: ActionFunctionArgs) =>
  handleF67Action(request, getBatch14RuntimeDeps());
