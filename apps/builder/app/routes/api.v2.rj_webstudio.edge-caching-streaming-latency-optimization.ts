import {
  handleEdgePerfAction,
  handleEdgePerfLoader,
} from "../../../../core/perf/edge_caching_streaming_latency_optimization_adapter";

export const loader = async (args: {
  readonly request: Request;
}): Promise<Response> => {
  return handleEdgePerfLoader(args);
};

export const action = async (args: {
  readonly request: Request;
}): Promise<Response> => {
  return handleEdgePerfAction(args);
};
