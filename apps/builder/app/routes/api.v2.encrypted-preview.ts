import type { ActionFunctionArgs, LoaderFunctionArgs } from "@remix-run/node";
import {
  handleF75Action,
  handleF75Loader,
} from "~/services/r05-batch15/f75-encrypted-preview.server";
import { getBatch15RuntimeDeps } from "~/services/r05-batch15/runtime-composition.server";

export const loader = async ({ request }: LoaderFunctionArgs) =>
  handleF75Loader(request, getBatch15RuntimeDeps());

export const action = async ({ request }: ActionFunctionArgs) =>
  handleF75Action(request, getBatch15RuntimeDeps());
