import type { ActionFunctionArgs, LoaderFunctionArgs } from "@remix-run/node";
import {
  handleF58Action,
  handleF58Loader,
} from "../services/r05-batch12/f58-json-ld-graphs.server";
import { getBatch12RuntimeDeps } from "../services/r05-batch12/runtime-composition.server";

export const loader = async ({ request }: LoaderFunctionArgs) =>
  handleF58Loader(request, getBatch12RuntimeDeps());

export const action = async ({ request }: ActionFunctionArgs) =>
  handleF58Action(request, getBatch12RuntimeDeps());
