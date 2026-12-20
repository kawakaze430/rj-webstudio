import type { ActionFunctionArgs, LoaderFunctionArgs } from "@remix-run/node";
import {
  handleF28Action,
  handleF28Loader,
} from "../services/r05-batch6/f28-lightrag-graph.server";
import { getBatch6RuntimeDeps } from "../services/r05-batch6/runtime-composition.server";

export const loader = async ({ request }: LoaderFunctionArgs) =>
  handleF28Loader(request, getBatch6RuntimeDeps());

export const action = async ({ request }: ActionFunctionArgs) =>
  handleF28Action(request, getBatch6RuntimeDeps());
