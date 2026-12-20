import type { ActionFunctionArgs, LoaderFunctionArgs } from "@remix-run/node";
import {
  handleF33Action,
  handleF33Loader,
} from "../services/r05-batch7/f33-i18n-pack.server";
import { getBatch7RuntimeDeps } from "../services/r05-batch7/runtime-composition.server";

export const loader = async ({ request }: LoaderFunctionArgs) =>
  handleF33Loader(request, getBatch7RuntimeDeps());

export const action = async ({ request }: ActionFunctionArgs) =>
  handleF33Action(request, getBatch7RuntimeDeps());
