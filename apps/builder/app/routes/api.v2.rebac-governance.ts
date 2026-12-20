import type { ActionFunctionArgs, LoaderFunctionArgs } from "@remix-run/node";
import {
  handleF52Action,
  handleF52Loader,
} from "../services/r05-batch11/f52-rebac-governance.server";
import { getBatch11RuntimeDeps } from "../services/r05-batch11/runtime-composition.server";

export const loader = async ({ request }: LoaderFunctionArgs) =>
  handleF52Loader(request, getBatch11RuntimeDeps());

export const action = async ({ request }: ActionFunctionArgs) =>
  handleF52Action(request, getBatch11RuntimeDeps());
