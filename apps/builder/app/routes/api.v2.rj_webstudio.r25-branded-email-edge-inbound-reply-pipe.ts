import {
  handleBrandedEmailAction,
  handleBrandedEmailLoader,
} from "../../../../comms/email/r25_branded_email_edge_inbound_reply_pipe_adapter";

export const loader = async ({
  request,
}: {
  readonly request: Request;
}): Promise<Response> => {
  return handleBrandedEmailLoader(request);
};

export const action = async ({
  request,
}: {
  readonly request: Request;
}): Promise<Response> => {
  return handleBrandedEmailAction(request);
};
