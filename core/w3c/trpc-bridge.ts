import {
  FileBackedStateRepository,
  InMemoryStateRepository,
} from "./state-repository.js";
import { W3cDesignTokenSystemAdapter } from "./w3c_design_token_system_adapter.js";
import type {
  AuthContext,
  W3cHealthStatus,
} from "./w3c_design_token_system_adapter.js";
import type {
  CompileTokensOutput,
  PersistedStateRecord,
} from "./w3c_design_token_system_schema.js";
import { W3cDesignTokenSystemService } from "./w3c_design_token_system_service.js";
import type { StateRepositoryPort } from "./w3c_design_token_system_service.js";

export type W3cTrpcGetExecutionInput = {
  tenantId: string;
  executionId: string;
};

export type W3cTrpcListExecutionsInput = {
  tenantId: string;
  limit?: number;
};

export type W3cTrpcProcedures = {
  compile: (auth: AuthContext, input: unknown) => Promise<CompileTokensOutput>;
  getExecution: (
    auth: AuthContext,
    input: W3cTrpcGetExecutionInput
  ) => Promise<CompileTokensOutput | null>;
  listExecutions: (
    auth: AuthContext,
    input: W3cTrpcListExecutionsInput
  ) => Promise<readonly PersistedStateRecord[]>;
  health: () => W3cHealthStatus;
};

/**
 * Framework-agnostic internal tRPC procedure handlers for Builder, CLI,
 * dashboard, and canvas JSON calls (strictly following AGENTS.md).
 */
export const createW3cTrpcProcedures = (
  adapter: W3cDesignTokenSystemAdapter
): W3cTrpcProcedures => {
  return {
    compile: async (
      auth: AuthContext,
      input: unknown
    ): Promise<CompileTokensOutput> => {
      return adapter.executeCompile(auth, input);
    },
    getExecution: async (
      auth: AuthContext,
      input: W3cTrpcGetExecutionInput
    ): Promise<CompileTokensOutput | null> => {
      return adapter.getExecution(auth, input.tenantId, input.executionId);
    },
    listExecutions: async (
      auth: AuthContext,
      input: W3cTrpcListExecutionsInput
    ): Promise<readonly PersistedStateRecord[]> => {
      return adapter.listExecutions(auth, input.tenantId, input.limit);
    },
    health: (): W3cHealthStatus => {
      return adapter.getHealth();
    },
  };
};

export type DefaultAdapterOptions = {
  dataDir?: string;
  repository?: StateRepositoryPort;
  isFeatureEnabled?: () => boolean;
};

export const createDefaultW3cAdapter = (
  options?: DefaultAdapterOptions
): W3cDesignTokenSystemAdapter => {
  const configuredDataDir =
    options?.dataDir ?? process.env.W3C_STATE_DATA_DIR?.trim();
  const repository: StateRepositoryPort =
    options?.repository ??
    (configuredDataDir && configuredDataDir.length > 0
      ? new FileBackedStateRepository({ dataDir: configuredDataDir })
      : new InMemoryStateRepository());
  const service = new W3cDesignTokenSystemService({ repository });
  return new W3cDesignTokenSystemAdapter({
    service,
    isFeatureEnabled: options?.isFeatureEnabled,
  });
};
