import type { ActionFunctionArgs, LoaderFunctionArgs } from "@remix-run/node";
import {
  handleF78Action,
  handleF78Loader,
} from "~/services/r05-batch16/f78-brand-evolution.server";
import { getBatch16RuntimeDeps } from "~/services/r05-batch16/runtime-composition.server";

export const loader = async ({ request }: LoaderFunctionArgs) =>
  handleF78Loader(request, getBatch16RuntimeDeps());

export const action = async ({ request }: ActionFunctionArgs) =>
  handleF78Action(request, getBatch16RuntimeDeps());
