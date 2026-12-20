import type { ActionFunctionArgs, LoaderFunctionArgs } from "@remix-run/node";
import {
  handleF47Action,
  handleF47Loader,
} from "../services/r05-batch10/f47-geo-routing.server";
import { getBatch10RuntimeDeps } from "../services/r05-batch10/runtime-composition.server";

export const loader = async ({ request }: LoaderFunctionArgs) =>
  handleF47Loader(request, getBatch10RuntimeDeps());

export const action = async ({ request }: ActionFunctionArgs) =>
  handleF47Action(request, getBatch10RuntimeDeps());
