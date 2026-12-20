import type { ActionFunctionArgs, LoaderFunctionArgs } from "@remix-run/node";
import {
  handleF72Action,
  handleF72Loader,
} from "~/services/r05-batch15/f72-visual-diff-gate.server";
import { getBatch15RuntimeDeps } from "~/services/r05-batch15/runtime-composition.server";

export const loader = async ({ request }: LoaderFunctionArgs) =>
  handleF72Loader(request, getBatch15RuntimeDeps());

export const action = async ({ request }: ActionFunctionArgs) =>
  handleF72Action(request, getBatch15RuntimeDeps());
