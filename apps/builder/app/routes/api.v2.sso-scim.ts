import type { ActionFunctionArgs, LoaderFunctionArgs } from "@remix-run/node";
import {
  handleF27Action,
  handleF27Loader,
} from "../services/r05-batch6/f27-sso-scim.server";
import { getBatch6RuntimeDeps } from "../services/r05-batch6/runtime-composition.server";

export const loader = async ({ request }: LoaderFunctionArgs) =>
  handleF27Loader(request, getBatch6RuntimeDeps());

export const action = async ({ request }: ActionFunctionArgs) =>
  handleF27Action(request, getBatch6RuntimeDeps());
