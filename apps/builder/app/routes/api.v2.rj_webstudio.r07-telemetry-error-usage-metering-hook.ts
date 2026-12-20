import type { ActionFunctionArgs, LoaderFunctionArgs } from "@remix-run/node";
import {
  handleF11Action,
  handleF11Loader,
} from "../services/r05-batch3/f11-telemetry-otel.server";
import { getBatch3RuntimeDeps } from "../services/r05-batch3/runtime-composition.server";

export const loader = async ({ request }: LoaderFunctionArgs) =>
  handleF11Loader(request, getBatch3RuntimeDeps());

export const action = async ({ request }: ActionFunctionArgs) =>
  handleF11Action(request, getBatch3RuntimeDeps());
