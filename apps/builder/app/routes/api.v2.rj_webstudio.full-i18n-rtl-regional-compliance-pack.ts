import {
  handleFullI18nRtlRegionalCompliancePackAction,
  handleFullI18nRtlRegionalCompliancePackLoader,
} from "../../../../ux/i18n/full_i18n_rtl_regional_compliance_pack_adapter";

export const loader = async ({
  request,
}: {
  request: Request;
}): Promise<Response> => {
  return handleFullI18nRtlRegionalCompliancePackLoader(request);
};

export const action = async ({
  request,
}: {
  request: Request;
}): Promise<Response> => {
  return handleFullI18nRtlRegionalCompliancePackAction(request);
};
