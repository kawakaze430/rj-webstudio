import type { ActionFunctionArgs, LoaderFunctionArgs } from "@remix-run/node";
import {
  handleF32Action,
  handleF32Loader,
} from "../services/r05-batch7/f32-plugin-runtime.server";
import { getBatch7RuntimeDeps } from "../services/r05-batch7/runtime-composition.server";

export const loader = async ({ request }: LoaderFunctionArgs) =>
  handleF32Loader(request, getBatch7RuntimeDeps());

export const action = async ({ request }: ActionFunctionArgs) =>
  handleF32Action(request, getBatch7RuntimeDeps());
