import type { ActionFunctionArgs, LoaderFunctionArgs } from "@remix-run/node";
import {
  handleF79Action,
  handleF79Loader,
} from "~/services/r05-batch16/f79-open-weight-ai-strategy.server";
import { getBatch16RuntimeDeps } from "~/services/r05-batch16/runtime-composition.server";

export const loader = async ({ request }: LoaderFunctionArgs) =>
  handleF79Loader(request, getBatch16RuntimeDeps());

export const action = async ({ request }: ActionFunctionArgs) =>
  handleF79Action(request, getBatch16RuntimeDeps());
