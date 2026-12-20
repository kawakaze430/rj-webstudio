import type { ActionFunctionArgs, LoaderFunctionArgs } from "@remix-run/node";
import {
  handleF22Action,
  handleF22Loader,
} from "../services/r05-batch5/f22-crdt-multiplayer.server";
import { getBatch5RuntimeDeps } from "../services/r05-batch5/runtime-composition.server";

export const loader = async ({ request }: LoaderFunctionArgs) =>
  handleF22Loader(request, getBatch5RuntimeDeps());

export const action = async ({ request }: ActionFunctionArgs) =>
  handleF22Action(request, getBatch5RuntimeDeps());
