import type { ActionFunctionArgs, LoaderFunctionArgs } from "@remix-run/node";
import {
  handleF51Action,
  handleF51Loader,
} from "~/services/r05-batch11/f51-crdt-branches.server";

export const loader = async ({
  request,
}: LoaderFunctionArgs): Promise<Response> => handleF51Loader(request);

export const action = async ({
  request,
}: ActionFunctionArgs): Promise<Response> => handleF51Action(request);
