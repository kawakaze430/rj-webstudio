import type { ActionFunctionArgs, LoaderFunctionArgs } from "@remix-run/node";
import {
  handleF74Action,
  handleF74Loader,
} from "~/services/r05-batch15/f74-white-label-agency.server";
import { getBatch15RuntimeDeps } from "~/services/r05-batch15/runtime-composition.server";

export const loader = async ({ request }: LoaderFunctionArgs) =>
  handleF74Loader(request, getBatch15RuntimeDeps());

export const action = async ({ request }: ActionFunctionArgs) =>
  handleF74Action(request, getBatch15RuntimeDeps());
