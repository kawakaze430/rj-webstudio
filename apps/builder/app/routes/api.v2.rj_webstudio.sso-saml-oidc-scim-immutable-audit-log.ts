import type { ActionFunctionArgs, LoaderFunctionArgs } from "@remix-run/node";
import {
  handleEnterpriseSsoAction,
  handleEnterpriseSsoLoader,
} from "../../../../enterprise/sso/sso_saml_oidc_scim_immutable_audit_log_adapter";

export const loader = async (args: LoaderFunctionArgs): Promise<Response> => {
  return handleEnterpriseSsoLoader(args);
};

export const action = async (args: ActionFunctionArgs): Promise<Response> => {
  return handleEnterpriseSsoAction(args);
};
