import type { ActionFunctionArgs, LoaderFunctionArgs } from "@remix-run/node";
import {
  handleF63Action,
  handleF63Loader,
} from "~/services/r05-batch13/f63-pseo-matrix.server";
import { getBatch13RuntimeDeps } from "~/services/r05-batch13/runtime-composition.server";

export const loader = async ({ request }: LoaderFunctionArgs) =>
  handleF63Loader(request, getBatch13RuntimeDeps());

export const action = async ({ request }: ActionFunctionArgs) =>
  handleF63Action(request, getBatch13RuntimeDeps());
