import type { ActionFunctionArgs, LoaderFunctionArgs } from "@remix-run/node";
import {
  handleF77Action,
  handleF77Loader,
} from "~/services/r05-batch16/f77-edge-personalization.server";
import { getBatch16RuntimeDeps } from "~/services/r05-batch16/runtime-composition.server";

export const loader = async ({ request }: LoaderFunctionArgs) =>
  handleF77Loader(request, getBatch16RuntimeDeps());

export const action = async ({ request }: ActionFunctionArgs) =>
  handleF77Action(request, getBatch16RuntimeDeps());
