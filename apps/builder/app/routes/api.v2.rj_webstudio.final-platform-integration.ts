import {
  handlePlatformIntegrationAction,
  handlePlatformIntegrationLoader,
  type RemixRouteArgs,
} from "../../../../packages/platform-adapter/src/p5_bridge";

export const loader = async (args: RemixRouteArgs): Promise<Response> => {
  return handlePlatformIntegrationLoader(args);
};

export const action = async (args: RemixRouteArgs): Promise<Response> => {
  return handlePlatformIntegrationAction(args);
};
