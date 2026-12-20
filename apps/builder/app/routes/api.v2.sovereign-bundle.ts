import type { ActionFunctionArgs, LoaderFunctionArgs } from "@remix-run/node";
import {
  handleF31Action,
  handleF31Loader,
} from "~/services/r05-batch7/f31-sovereign-bundle.server";

export const loader = async ({
  request,
}: LoaderFunctionArgs): Promise<Response> => handleF31Loader(request);

export const action = async ({
  request,
}: ActionFunctionArgs): Promise<Response> => handleF31Action(request);
