import type { ActionFunctionArgs, LoaderFunctionArgs } from "@remix-run/node";
import {
  handleF25Action,
  handleF25Loader,
} from "../services/r05-batch5/f25-feature-flags.server";
import { getBatch5RuntimeDeps } from "../services/r05-batch5/runtime-composition.server";

export const loader = async ({ request }: LoaderFunctionArgs) =>
  handleF25Loader(request, getBatch5RuntimeDeps());

export const action = async ({ request }: ActionFunctionArgs) =>
  handleF25Action(request, getBatch5RuntimeDeps());
