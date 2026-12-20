import type { ActionFunctionArgs, LoaderFunctionArgs } from "@remix-run/node";
import {
  handleF41Action,
  handleF41Loader,
} from "~/services/r05-batch9/f41-container-queries.server";

export const loader = async ({
  request,
}: LoaderFunctionArgs): Promise<Response> => handleF41Loader(request);

export const action = async ({
  request,
}: ActionFunctionArgs): Promise<Response> => handleF41Action(request);
