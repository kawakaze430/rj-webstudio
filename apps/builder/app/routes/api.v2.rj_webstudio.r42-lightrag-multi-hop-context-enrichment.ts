import {
  handleLightRagAction,
  handleLightRagLoader,
} from "../../../../ai/graph-rag/r42_lightrag_multi_hop_context_enrichment_adapter";
import type { RouteHandlerArgs } from "../../../../ai/graph-rag/r42_lightrag_multi_hop_context_enrichment_adapter";

export const loader = async (args: RouteHandlerArgs): Promise<Response> => {
  return handleLightRagLoader(args);
};

export const action = async (args: RouteHandlerArgs): Promise<Response> => {
  return handleLightRagAction(args);
};
