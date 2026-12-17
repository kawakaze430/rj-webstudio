import {
  handleFeatureFlagsAction,
  handleFeatureFlagsLoader,
} from "../../../../flags/growthbook/r16_feature_flags_controlled_rollout_sdk_adapter";

export const loader = async (args: {
  readonly request: Request;
}): Promise<Response> => {
  return handleFeatureFlagsLoader(args);
};

export const action = async (args: {
  readonly request: Request;
}): Promise<Response> => {
  return handleFeatureFlagsAction(args);
};
