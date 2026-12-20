import type { ActionFunctionArgs, LoaderFunctionArgs } from "@remix-run/node";
import {
  handleF23Action,
  handleF23Loader,
} from "../services/r05-batch5/f23-embedded-analytics.server";
import { getBatch5RuntimeDeps } from "../services/r05-batch5/runtime-composition.server";

export const loader = async ({ request }: LoaderFunctionArgs) =>
  handleF23Loader(request, getBatch5RuntimeDeps());

export const action = async ({ request }: ActionFunctionArgs) =>
  handleF23Action(request, getBatch5RuntimeDeps());
