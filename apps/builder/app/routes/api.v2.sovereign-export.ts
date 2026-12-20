import type { ActionFunctionArgs, LoaderFunctionArgs } from "@remix-run/node";
import {
  handleF68Action,
  handleF68Loader,
} from "~/services/r05-batch14/f68-sovereign-export.server";
import { getBatch14RuntimeDeps } from "~/services/r05-batch14/runtime-composition.server";

export const loader = async ({ request }: LoaderFunctionArgs) =>
  handleF68Loader(request, getBatch14RuntimeDeps());

export const action = async ({ request }: ActionFunctionArgs) =>
  handleF68Action(request, getBatch14RuntimeDeps());
