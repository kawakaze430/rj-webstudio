import type { ActionFunctionArgs, LoaderFunctionArgs } from "@remix-run/node";
import {
  handleF59Action,
  handleF59Loader,
} from "../services/r05-batch12/f59-geo-markdown-twins.server";
import { getBatch12RuntimeDeps } from "../services/r05-batch12/runtime-composition.server";

export const loader = async ({ request }: LoaderFunctionArgs) =>
  handleF59Loader(request, getBatch12RuntimeDeps());

export const action = async ({ request }: ActionFunctionArgs) =>
  handleF59Action(request, getBatch12RuntimeDeps());
