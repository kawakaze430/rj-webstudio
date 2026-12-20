import type { ActionFunctionArgs, LoaderFunctionArgs } from "@remix-run/node";
import {
  handleF06Action,
  handleF06Loader,
} from "../services/r05-batch2/f06-cwv-optimizer.server";
import { getBatch2RuntimeDeps } from "../services/r05-batch2/runtime-composition.server";

export const loader = async ({ request }: LoaderFunctionArgs) =>
  handleF06Loader(request, getBatch2RuntimeDeps());

export const action = async ({ request }: ActionFunctionArgs) =>
  handleF06Action(request, getBatch2RuntimeDeps());
