import {
  handleFrozenSdkAction,
  handleFrozenSdkLoader,
} from "../../../../sdk/v1/frozen_v1_0_openapi_grpc_typed_client_sdks_adapter";

type RouteHandlerArgs = {
  request: Request;
};

export const loader = async (args: RouteHandlerArgs): Promise<Response> => {
  return handleFrozenSdkLoader(args);
};

export const action = async (args: RouteHandlerArgs): Promise<Response> => {
  return handleFrozenSdkAction(args);
};
