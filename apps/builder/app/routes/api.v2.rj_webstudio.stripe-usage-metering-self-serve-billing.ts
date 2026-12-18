import {
  handleBillingAction,
  handleBillingLoader,
} from "../../../../billing/metering/stripe_usage_metering_self_serve_billing_adapter";

export const loader = async ({
  request,
}: {
  readonly request: Request;
}): Promise<Response> => {
  return handleBillingLoader(request);
};

export const action = async ({
  request,
}: {
  readonly request: Request;
}): Promise<Response> => {
  return handleBillingAction(request);
};
