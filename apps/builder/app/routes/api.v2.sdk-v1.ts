import type { ActionFunctionArgs, LoaderFunctionArgs } from "@remix-run/node";
import {
  handleF16Action,
  handleF16Loader,
} from "../services/r05-batch4/f16-sdk-v1.server";
import { getBatch4RuntimeDeps } from "../services/r05-batch4/runtime-composition.server";

export const loader = async ({ request }: LoaderFunctionArgs) =>
  handleF16Loader(request, getBatch4RuntimeDeps());

export const action = async ({ request }: ActionFunctionArgs) =>
  handleF16Action(request, getBatch4RuntimeDeps());
