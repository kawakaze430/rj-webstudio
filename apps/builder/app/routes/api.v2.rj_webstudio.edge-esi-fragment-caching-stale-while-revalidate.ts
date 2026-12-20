import type { ActionFunctionArgs, LoaderFunctionArgs } from "@remix-run/node";
import {
  handleF46Action,
  handleF46Loader,
} from "~/services/r05-batch10/f46-edge-esi.server";

export const loader = async ({
  request,
}: LoaderFunctionArgs): Promise<Response> => handleF46Loader(request);

export const action = async ({
  request,
}: ActionFunctionArgs): Promise<Response> => handleF46Action(request);
