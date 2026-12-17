import {
  handleOcrIngestionAction,
  handleOcrIngestionLoader,
} from "../../../../ingest/ocr/r34_neural_ocr_r43_attachment_ingestion_adapter";

interface RemixRouteArgs {
  readonly request: Request;
}

export const loader = async ({
  request,
}: RemixRouteArgs): Promise<Response> => {
  return handleOcrIngestionLoader(request);
};

export const action = async ({
  request,
}: RemixRouteArgs): Promise<Response> => {
  return handleOcrIngestionAction(request);
};
