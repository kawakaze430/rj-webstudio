import {
  handleHybridSearchAction,
  handleHybridSearchLoader,
} from "../../../../search/meili/r24_hybrid_lexical_vector_search_adapter_adapter";

export const loader = async ({
  request,
}: {
  readonly request: Request;
}): Promise<Response> => {
  return handleHybridSearchLoader(request);
};

export const action = async ({
  request,
}: {
  readonly request: Request;
}): Promise<Response> => {
  return handleHybridSearchAction(request);
};
