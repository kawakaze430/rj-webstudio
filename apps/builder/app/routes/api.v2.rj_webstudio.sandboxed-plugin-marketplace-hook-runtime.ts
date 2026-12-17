import type { ActionFunctionArgs, LoaderFunctionArgs } from "@remix-run/node";
import {
  handlePluginRuntimeAction,
  handlePluginRuntimeLoader,
} from "../../../../plugins/runtime/sandboxed_plugin_marketplace_hook_runtime_adapter";

export const loader = async (args: LoaderFunctionArgs): Promise<Response> => {
  return handlePluginRuntimeLoader(args.request);
};

export const action = async (args: ActionFunctionArgs): Promise<Response> => {
  return handlePluginRuntimeAction(args.request);
};
