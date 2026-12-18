import {
  handleGeoReplicationAction,
  handleGeoReplicationLoader,
} from "../../../../infra/multi-region/active_active_multi_region_geo_replication_adapter";

export const loader = async ({
  request,
}: {
  request: Request;
}): Promise<Response> => {
  return handleGeoReplicationLoader(request);
};

export const action = async ({
  request,
}: {
  request: Request;
}): Promise<Response> => {
  return handleGeoReplicationAction(request);
};
