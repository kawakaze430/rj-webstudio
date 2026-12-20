import type { ActionFunctionArgs, LoaderFunctionArgs } from "@remix-run/node";
import {
  handleF80Action,
  handleF80Loader,
} from "~/services/r05-batch16/f80-autonomous-nl-exec.server";
import { getBatch16RuntimeDeps } from "~/services/r05-batch16/runtime-composition.server";

export const loader = async ({ request }: LoaderFunctionArgs) =>
  handleF80Loader(request, getBatch16RuntimeDeps());

export const action = async ({ request }: ActionFunctionArgs) =>
  handleF80Action(request, getBatch16RuntimeDeps());
