import type { ActionFunctionArgs, LoaderFunctionArgs } from "@remix-run/node";
import {
  handleF36Action,
  handleF36Loader,
} from "~/services/r05-batch8/f36-multi-region.server";

export const loader = async ({
  request,
}: LoaderFunctionArgs): Promise<Response> => handleF36Loader(request);

export const action = async ({
  request,
}: ActionFunctionArgs): Promise<Response> => handleF36Action(request);
