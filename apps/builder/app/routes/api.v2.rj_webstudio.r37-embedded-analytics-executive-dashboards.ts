import {
  handleR37Action,
  handleR37Loader,
} from "../../../../analytics/bi/r37_embedded_analytics_executive_dashboards_adapter";

export const loader = async ({
  request,
}: {
  readonly request: Request;
}): Promise<Response> => {
  return handleR37Loader({ request });
};

export const action = async ({
  request,
}: {
  readonly request: Request;
}): Promise<Response> => {
  return handleR37Action({ request });
};
