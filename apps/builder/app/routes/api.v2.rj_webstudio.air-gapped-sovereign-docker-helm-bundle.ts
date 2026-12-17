import type { ActionFunctionArgs, LoaderFunctionArgs } from "@remix-run/node";
import {
  action as sovereignBundleAction,
  loader as sovereignBundleLoader,
} from "../../../../deploy/sovereign/air_gapped_sovereign_docker_helm_bundle_adapter";

export const loader = (args: LoaderFunctionArgs): Promise<Response> => {
  return sovereignBundleLoader({ request: args.request });
};

export const action = (args: ActionFunctionArgs): Promise<Response> => {
  return sovereignBundleAction({ request: args.request });
};
