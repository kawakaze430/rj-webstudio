import type { ActionFunctionArgs, LoaderFunctionArgs } from "@remix-run/node";
import {
  handleF37Action,
  handleF37Loader,
} from "../services/r05-batch8/f37-federated-sharing.server";
import { getBatch8RuntimeDeps } from "../services/r05-batch8/runtime-composition.server";

export const loader = async ({ request }: LoaderFunctionArgs) =>
  handleF37Loader(request, getBatch8RuntimeDeps());

export const action = async ({ request }: ActionFunctionArgs) =>
  handleF37Action(request, getBatch8RuntimeDeps());
