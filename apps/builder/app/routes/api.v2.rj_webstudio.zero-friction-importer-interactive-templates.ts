import {
  handleOnboardingImporterAction,
  handleOnboardingImporterGet,
} from "../../../../ux/onboarding/zero_friction_importer_interactive_templates_adapter";

export const loader = ({
  request,
}: {
  readonly request: Request;
}): Promise<Response> => {
  return handleOnboardingImporterGet(request);
};

export const action = ({
  request,
}: {
  readonly request: Request;
}): Promise<Response> => {
  return handleOnboardingImporterAction(request);
};
