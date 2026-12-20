import type { ActionFunctionArgs, LoaderFunctionArgs } from "@remix-run/node";
import {
  handleF66Action,
  handleF66Loader,
} from "~/services/r05-batch14/f66-print-pdf.server";
import { getBatch14RuntimeDeps } from "~/services/r05-batch14/runtime-composition.server";

export const loader = async ({ request }: LoaderFunctionArgs) =>
  handleF66Loader(request, getBatch14RuntimeDeps());

export const action = async ({ request }: ActionFunctionArgs) =>
  handleF66Action(request, getBatch14RuntimeDeps());
