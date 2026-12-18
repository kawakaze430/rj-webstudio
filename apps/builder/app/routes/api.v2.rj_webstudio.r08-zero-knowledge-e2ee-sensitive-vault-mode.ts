import {
  handleZeroKnowledgeVaultAction,
  handleZeroKnowledgeVaultLoader,
} from "../../../../security/e2ee/r08_zero_knowledge_e2ee_sensitive_vault_mode_adapter";
import type { VaultRouteArgs } from "../../../../security/e2ee/r08_zero_knowledge_e2ee_sensitive_vault_mode_adapter";

export const loader = async ({
  request,
}: VaultRouteArgs): Promise<Response> => {
  return handleZeroKnowledgeVaultLoader({ request });
};

export const action = async ({
  request,
}: VaultRouteArgs): Promise<Response> => {
  return handleZeroKnowledgeVaultAction({ request });
};
