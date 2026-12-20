import type { ActionFunctionArgs, LoaderFunctionArgs } from "@remix-run/node";
import {
  handleF62Action,
  handleF62Loader,
} from "../services/r05-batch13/f62-federated-cms.server";
import { getBatch13RuntimeDeps } from "../services/r05-batch13/runtime-composition.server";

export const loader = async ({
  request,
}: LoaderFunctionArgs): Promise<Response> =>
  handleF62Loader(request, getBatch13RuntimeDeps());

export const action = async ({
  request,
}: ActionFunctionArgs): Promise<Response> =>
  handleF62Action(request, getBatch13RuntimeDeps());
