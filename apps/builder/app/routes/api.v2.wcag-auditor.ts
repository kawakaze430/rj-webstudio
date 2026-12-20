import type { ActionFunctionArgs, LoaderFunctionArgs } from "@remix-run/node";
import {
  handleF60Action,
  handleF60Loader,
} from "../services/r05-batch12/f60-wcag-auditor.server";
import { getBatch12RuntimeDeps } from "../services/r05-batch12/runtime-composition.server";

export const loader = async ({ request }: LoaderFunctionArgs) =>
  handleF60Loader(request, getBatch12RuntimeDeps());

export const action = async ({ request }: ActionFunctionArgs) =>
  handleF60Action(request, getBatch12RuntimeDeps());
