import type { ActionFunctionArgs, LoaderFunctionArgs } from "@remix-run/node";
import {
  handleF55Action,
  handleF55Loader,
} from "../services/r05-batch11/f55-art-directed-media.server";
import { getBatch11RuntimeDeps } from "../services/r05-batch11/runtime-composition.server";

export const loader = async ({ request }: LoaderFunctionArgs) =>
  handleF55Loader(request, getBatch11RuntimeDeps());

export const action = async ({ request }: ActionFunctionArgs) =>
  handleF55Action(request, getBatch11RuntimeDeps());
