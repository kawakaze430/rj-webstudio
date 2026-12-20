import type { ActionFunctionArgs, LoaderFunctionArgs } from "@remix-run/node";
import {
  handleF56Action,
  handleF56Loader,
} from "~/services/r05-batch12/f56-scheduling-blocks.server";
import { getBatch12RuntimeDeps } from "~/services/r05-batch12/runtime-composition.server";

export const loader = async ({ request }: LoaderFunctionArgs) =>
  handleF56Loader(request, getBatch12RuntimeDeps());

export const action = async ({ request }: ActionFunctionArgs) =>
  handleF56Action(request, getBatch12RuntimeDeps());
