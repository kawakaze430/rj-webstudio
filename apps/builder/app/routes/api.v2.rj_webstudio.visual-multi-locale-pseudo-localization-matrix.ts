import type { ActionFunctionArgs, LoaderFunctionArgs } from "@remix-run/node";
import {
  handleF49Action,
  handleF49Loader,
} from "../services/r05-batch10/f49-locale-matrix.server";
import { getBatch10RuntimeDeps } from "../services/r05-batch10/runtime-composition.server";

export const loader = async ({ request }: LoaderFunctionArgs) =>
  handleF49Loader(request, getBatch10RuntimeDeps());

export const action = async ({ request }: ActionFunctionArgs) =>
  handleF49Action(request, getBatch10RuntimeDeps());
