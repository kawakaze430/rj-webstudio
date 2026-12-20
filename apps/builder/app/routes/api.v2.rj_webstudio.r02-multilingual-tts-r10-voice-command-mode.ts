import type { ActionFunctionArgs, LoaderFunctionArgs } from "@remix-run/node";
import {
  handleF29Action,
  handleF29Loader,
} from "../services/r05-batch6/f29-multilingual-voice.server";
import { getBatch6RuntimeDeps } from "../services/r05-batch6/runtime-composition.server";

export const loader = async ({ request }: LoaderFunctionArgs) =>
  handleF29Loader(request, getBatch6RuntimeDeps());

export const action = async ({ request }: ActionFunctionArgs) =>
  handleF29Action(request, getBatch6RuntimeDeps());
