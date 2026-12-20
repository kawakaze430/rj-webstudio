import type { ActionFunctionArgs, LoaderFunctionArgs } from "@remix-run/node";
import {
  handleF30Action,
  handleF30Loader,
} from "../services/r05-batch6/f30-neural-ocr.server";
import { getBatch6RuntimeDeps } from "../services/r05-batch6/runtime-composition.server";

export const loader = async ({ request }: LoaderFunctionArgs) =>
  handleF30Loader(request, getBatch6RuntimeDeps());

export const action = async ({ request }: ActionFunctionArgs) =>
  handleF30Action(request, getBatch6RuntimeDeps());
