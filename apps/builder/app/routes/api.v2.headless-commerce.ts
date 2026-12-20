import type { ActionFunctionArgs, LoaderFunctionArgs } from "@remix-run/node";
import {
  handleF64Action,
  handleF64Loader,
} from "~/services/r05-batch13/f64-headless-commerce.server";
import { getBatch13RuntimeDeps } from "~/services/r05-batch13/runtime-composition.server";

export const loader = async ({ request }: LoaderFunctionArgs) =>
  handleF64Loader(request, getBatch13RuntimeDeps());

export const action = async ({ request }: ActionFunctionArgs) =>
  handleF64Action(request, getBatch13RuntimeDeps());
