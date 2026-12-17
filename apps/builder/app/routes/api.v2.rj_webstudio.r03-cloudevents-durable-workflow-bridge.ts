import type { ActionFunctionArgs, LoaderFunctionArgs } from "@remix-run/node";
import {
  handleR03CloudEventsBridgeAction,
  handleR03CloudEventsBridgeLoader,
} from "../../../../integrations/n8n/r03_cloudevents_durable_workflow_bridge_adapter";

export const loader = async ({
  request,
}: LoaderFunctionArgs): Promise<Response> => {
  return handleR03CloudEventsBridgeLoader({ request });
};

export const action = async ({
  request,
}: ActionFunctionArgs): Promise<Response> => {
  return handleR03CloudEventsBridgeAction({ request });
};
