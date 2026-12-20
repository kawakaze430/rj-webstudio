import type { ActionFunctionArgs, LoaderFunctionArgs } from "@remix-run/node";
import {
  handleF35Action,
  handleF35Loader,
} from "../services/r05-batch7/f35-autonomous-agent.server";
import { getBatch7RuntimeDeps } from "../services/r05-batch7/runtime-composition.server";

export const loader = async ({ request }: LoaderFunctionArgs) =>
  handleF35Loader(request, getBatch7RuntimeDeps());

export const action = async ({ request }: ActionFunctionArgs) =>
  handleF35Action(request, getBatch7RuntimeDeps());
