import type { ActionFunctionArgs, LoaderFunctionArgs } from "@remix-run/node";
import {
  handleF65Action,
  handleF65Loader,
} from "~/services/r05-batch13/f65-campaign-microsite.server";
import { getBatch13RuntimeDeps } from "~/services/r05-batch13/runtime-composition.server";

export const loader = async ({ request }: LoaderFunctionArgs) =>
  handleF65Loader(request, getBatch13RuntimeDeps());

export const action = async ({ request }: ActionFunctionArgs) =>
  handleF65Action(request, getBatch13RuntimeDeps());
