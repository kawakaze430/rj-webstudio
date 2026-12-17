import type { ActionFunctionArgs, LoaderFunctionArgs } from "@remix-run/node";
import {
  handleCiSuiteAction,
  handleCiSuiteLoader,
} from "../../../../tests/ci-suite/automated_contract_load_regression_ci_suite_adapter";

export const loader = async ({ request }: LoaderFunctionArgs) => {
  return handleCiSuiteLoader({ request });
};

export const action = async ({ request }: ActionFunctionArgs) => {
  return handleCiSuiteAction({ request });
};
