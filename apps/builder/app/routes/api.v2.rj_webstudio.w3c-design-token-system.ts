import type { ActionFunctionArgs, LoaderFunctionArgs } from "@remix-run/node";
import {
  handleF01Action,
  handleF01Loader,
} from "../services/r05-batch1/f01-w3c-tokens.server";
import { getBatch1RuntimeDeps } from "../services/r05-batch1/runtime-composition.server";

export const loader = async ({ request }: LoaderFunctionArgs) =>
  handleF01Loader(request, getBatch1RuntimeDeps());

export const action = async ({ request }: ActionFunctionArgs) =>
  handleF01Action(request, getBatch1RuntimeDeps());
