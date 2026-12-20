import type { ActionFunctionArgs, LoaderFunctionArgs } from "@remix-run/node";
import {
  handleF70Action,
  handleF70Loader,
} from "~/services/r05-batch14/f70-design-system-sync.server";
import { getBatch14RuntimeDeps } from "~/services/r05-batch14/runtime-composition.server";

export const loader = async ({ request }: LoaderFunctionArgs) =>
  handleF70Loader(request, getBatch14RuntimeDeps());

export const action = async ({ request }: ActionFunctionArgs) =>
  handleF70Action(request, getBatch14RuntimeDeps());
