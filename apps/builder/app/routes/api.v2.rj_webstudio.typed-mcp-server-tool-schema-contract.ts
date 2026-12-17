import type { ActionFunctionArgs, LoaderFunctionArgs } from "@remix-run/node";
import {
  handleMcpAction,
  handleMcpLoader,
} from "../../../../api/mcp/typed_mcp_server_tool_schema_contract_adapter";

export const loader = async ({
  request,
}: LoaderFunctionArgs): Promise<Response> => {
  return handleMcpLoader(request);
};

export const action = async ({
  request,
}: ActionFunctionArgs): Promise<Response> => {
  return handleMcpAction(request);
};
