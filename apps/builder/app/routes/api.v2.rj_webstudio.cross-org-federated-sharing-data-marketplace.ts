import {
  handleFederationAction,
  handleFederationLoader,
} from "../../../../enterprise/federation/cross_org_federated_sharing_data_marketplace_adapter";

export const loader = async ({
  request,
}: {
  readonly request: Request;
}): Promise<Response> => {
  return handleFederationLoader(request);
};

export const action = async ({
  request,
}: {
  readonly request: Request;
}): Promise<Response> => {
  return handleFederationAction(request);
};
