import type { ActionFunctionArgs, LoaderFunctionArgs } from "@remix-run/node";
import {
  handleF54Action,
  handleF54Loader,
} from "../services/r05-batch11/f54-edge-experiments.server";
import { getBatch11RuntimeDeps } from "../services/r05-batch11/runtime-composition.server";

export const loader = async ({ request }: LoaderFunctionArgs) =>
  handleF54Loader(request, getBatch11RuntimeDeps());

export const action = async ({ request }: ActionFunctionArgs) =>
  handleF54Action(request, getBatch11RuntimeDeps());
