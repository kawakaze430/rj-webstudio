import {
  handleAutonomousAgentAction,
  handleAutonomousAgentLoader,
} from "../../../../ai/autonomous-v2/self_optimizing_autonomous_domain_agent_v2_adapter";

type RouteHandlerArgs = {
  readonly request: Request;
};

export const loader = async ({
  request,
}: RouteHandlerArgs): Promise<Response> => {
  return handleAutonomousAgentLoader(request);
};

export const action = async ({
  request,
}: RouteHandlerArgs): Promise<Response> => {
  return handleAutonomousAgentAction(request);
};
