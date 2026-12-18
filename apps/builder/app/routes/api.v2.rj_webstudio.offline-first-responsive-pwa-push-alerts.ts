import {
  handlePwaAction,
  handlePwaLoader,
} from "../../../../mobile/pwa/offline_first_responsive_pwa_push_alerts_adapter";

export const loader = async ({
  request,
}: {
  request: Request;
}): Promise<Response> => {
  return handlePwaLoader(request);
};

export const action = async ({
  request,
}: {
  request: Request;
}): Promise<Response> => {
  return handlePwaAction(request);
};
