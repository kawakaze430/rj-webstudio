import type { ActionFunctionArgs, LoaderFunctionArgs } from "@remix-run/node";
import {
  handleF24Action,
  handleF24Loader,
} from "../services/r05-batch5/f24-pdf-export.server";
import { getBatch5RuntimeDeps } from "../services/r05-batch5/runtime-composition.server";

export const loader = async ({ request }: LoaderFunctionArgs) =>
  handleF24Loader(request, getBatch5RuntimeDeps());

export const action = async ({ request }: ActionFunctionArgs) =>
  handleF24Action(request, getBatch5RuntimeDeps());
