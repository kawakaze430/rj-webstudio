import type { ActionFunctionArgs, LoaderFunctionArgs } from "@remix-run/node";
import {
  handleF48Action,
  handleF48Loader,
} from "../services/r05-batch10/f48-cwv-carbon-gate.server";
import { getBatch10RuntimeDeps } from "../services/r05-batch10/runtime-composition.server";

export const loader = async ({ request }: LoaderFunctionArgs) =>
  handleF48Loader(request, getBatch10RuntimeDeps());

export const action = async ({ request }: ActionFunctionArgs) =>
  handleF48Action(request, getBatch10RuntimeDeps());
