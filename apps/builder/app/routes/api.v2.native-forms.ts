import type { ActionFunctionArgs, LoaderFunctionArgs } from "@remix-run/node";
import {
  handleF57Action,
  handleF57Loader,
} from "../services/r05-batch12/f57-native-forms.server";
import { getBatch12RuntimeDeps } from "../services/r05-batch12/runtime-composition.server";

export const loader = async ({ request }: LoaderFunctionArgs) =>
  handleF57Loader(request, getBatch12RuntimeDeps());

export const action = async ({ request }: ActionFunctionArgs) =>
  handleF57Action(request, getBatch12RuntimeDeps());
