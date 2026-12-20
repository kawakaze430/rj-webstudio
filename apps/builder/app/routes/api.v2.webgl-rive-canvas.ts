import type { ActionFunctionArgs, LoaderFunctionArgs } from "@remix-run/node";
import {
  handleF69Action,
  handleF69Loader,
} from "~/services/r05-batch14/f69-webgl-rive-canvas.server";
import { getBatch14RuntimeDeps } from "~/services/r05-batch14/runtime-composition.server";

export const loader = async ({ request }: LoaderFunctionArgs) =>
  handleF69Loader(request, getBatch14RuntimeDeps());

export const action = async ({ request }: ActionFunctionArgs) =>
  handleF69Action(request, getBatch14RuntimeDeps());
