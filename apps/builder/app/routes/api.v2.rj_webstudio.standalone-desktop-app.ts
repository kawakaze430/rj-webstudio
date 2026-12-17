import type { ActionFunctionArgs, LoaderFunctionArgs } from "@remix-run/node";
import {
  handleStandaloneDesktopAction,
  handleStandaloneDesktopLoader,
} from "../../../desktop/src/delta_sync_worker";

export const loader = async ({
  request,
}: LoaderFunctionArgs): Promise<Response> => {
  return handleStandaloneDesktopLoader({ request });
};

export const action = async ({
  request,
}: ActionFunctionArgs): Promise<Response> => {
  return handleStandaloneDesktopAction({ request });
};
