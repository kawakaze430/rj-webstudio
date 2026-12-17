import type { RemixRouteArgs } from "../../../../voice/multimodal/r02_multilingual_tts_r10_voice_command_mode_adapter";
import {
  action as voiceMultimodalAction,
  loader as voiceMultimodalLoader,
} from "../../../../voice/multimodal/r02_multilingual_tts_r10_voice_command_mode_adapter";

export const loader = async (args: RemixRouteArgs): Promise<Response> => {
  return voiceMultimodalLoader(args);
};

export const action = async (args: RemixRouteArgs): Promise<Response> => {
  return voiceMultimodalAction(args);
};
