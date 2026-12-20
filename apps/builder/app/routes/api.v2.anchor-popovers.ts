import type { ActionFunctionArgs, LoaderFunctionArgs } from "@remix-run/node";
import {
  handleF42Action,
  handleF42Loader,
} from "../services/r05-batch9/f42-anchor-popovers.server";
import { getBatch9RuntimeDeps } from "../services/r05-batch9/runtime-composition.server";

export const loader = async ({ request }: LoaderFunctionArgs) =>
  handleF42Loader(request, getBatch9RuntimeDeps());

export const action = async ({ request }: ActionFunctionArgs) =>
  handleF42Action(request, getBatch9RuntimeDeps());
