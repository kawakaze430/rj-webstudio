import type { ActionFunctionArgs, LoaderFunctionArgs } from "@remix-run/node";
import {
  handleF76Action,
  handleF76Loader,
} from "~/services/r05-batch16/f76-legacy-importer-v2.server";
import { getBatch16RuntimeDeps } from "~/services/r05-batch16/runtime-composition.server";

export const loader = async ({ request }: LoaderFunctionArgs) =>
  handleF76Loader(request, getBatch16RuntimeDeps());

export const action = async ({ request }: ActionFunctionArgs) =>
  handleF76Action(request, getBatch16RuntimeDeps());
