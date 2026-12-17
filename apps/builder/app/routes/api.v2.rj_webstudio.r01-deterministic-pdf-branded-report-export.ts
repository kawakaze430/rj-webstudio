import type { ActionFunctionArgs, LoaderFunctionArgs } from "@remix-run/node";
import {
  handlePdfExportAction,
  handlePdfExportLoader,
} from "../../../../export/pdf/r01_deterministic_pdf_branded_report_export_adapter";

export const loader = async ({
  request,
}: LoaderFunctionArgs): Promise<Response> => {
  return handlePdfExportLoader(request);
};

export const action = async ({
  request,
}: ActionFunctionArgs): Promise<Response> => {
  return handlePdfExportAction(request);
};
