import type { ActionFunctionArgs, LoaderFunctionArgs } from "@remix-run/node";
import {
  handleF61Action,
  handleF61Loader,
} from "~/services/r05-batch13/f61-subgrid-masonry.server";
import { getBatch13RuntimeDeps } from "~/services/r05-batch13/runtime-composition.server";

export const loader = async ({ request }: LoaderFunctionArgs) =>
  handleF61Loader(request, getBatch13RuntimeDeps());

export const action = async ({ request }: ActionFunctionArgs) =>
  handleF61Action(request, getBatch13RuntimeDeps());
