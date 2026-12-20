import type { ActionFunctionArgs, LoaderFunctionArgs } from "@remix-run/node";
import {
  handleF26Action,
  handleF26Loader,
} from "../services/r05-batch6/f26-branded-email.server";
import { getBatch6RuntimeDeps } from "../services/r05-batch6/runtime-composition.server";

export const loader = async ({ request }: LoaderFunctionArgs) =>
  handleF26Loader(request, getBatch6RuntimeDeps());

export const action = async ({ request }: ActionFunctionArgs) =>
  handleF26Action(request, getBatch6RuntimeDeps());
