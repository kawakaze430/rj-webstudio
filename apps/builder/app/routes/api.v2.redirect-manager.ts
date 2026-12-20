import type { ActionFunctionArgs, LoaderFunctionArgs } from "@remix-run/node";
import {
  handleF71Action,
  handleF71Loader,
} from "~/services/r05-batch15/f71-redirect-manager.server";
import { getBatch15RuntimeDeps } from "~/services/r05-batch15/runtime-composition.server";

export const loader = async ({ request }: LoaderFunctionArgs) =>
  handleF71Loader(request, getBatch15RuntimeDeps());

export const action = async ({ request }: ActionFunctionArgs) =>
  handleF71Action(request, getBatch15RuntimeDeps());
