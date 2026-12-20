import type { ActionFunctionArgs, LoaderFunctionArgs } from "@remix-run/node";
import {
  handleF34Action,
  handleF34Loader,
} from "../services/r05-batch7/f34-pwa-offline.server";
import { getBatch7RuntimeDeps } from "../services/r05-batch7/runtime-composition.server";

export const loader = async ({ request }: LoaderFunctionArgs) =>
  handleF34Loader(request, getBatch7RuntimeDeps());

export const action = async ({ request }: ActionFunctionArgs) =>
  handleF34Action(request, getBatch7RuntimeDeps());
