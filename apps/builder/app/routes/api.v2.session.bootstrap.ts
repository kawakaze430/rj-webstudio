import {
  handleStandaloneWebBootstrapAction,
  handleStandaloneWebBootstrapLoader,
} from "../../../web/src/routes/index";

type BootstrapRouteArgs = {
  readonly request: Request;
  readonly params?: Readonly<Record<string, string | undefined>>;
  readonly context?: unknown;
};

export const loader = async ({
  request,
}: BootstrapRouteArgs): Promise<Response> => {
  return handleStandaloneWebBootstrapLoader(request);
};

export const action = async ({
  request,
}: BootstrapRouteArgs): Promise<Response> => {
  return handleStandaloneWebBootstrapAction(request);
};
