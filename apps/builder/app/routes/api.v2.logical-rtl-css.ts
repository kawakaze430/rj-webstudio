import type { ActionFunctionArgs, LoaderFunctionArgs } from "@remix-run/node";
import {
  handleF50Action,
  handleF50Loader,
} from "../services/r05-batch10/f50-logical-rtl-css.server";
import { getBatch10RuntimeDeps } from "../services/r05-batch10/runtime-composition.server";

export const loader = async ({ request }: LoaderFunctionArgs) =>
  handleF50Loader(request, getBatch10RuntimeDeps());

export const action = async ({ request }: ActionFunctionArgs) =>
  handleF50Action(request, getBatch10RuntimeDeps());
