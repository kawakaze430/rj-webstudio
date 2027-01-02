const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

// The editor must start with persisted inputs, never a sample or compiled AST.
// The server merges edge deltas into the current snapshot using its own clocks.
export const prepareRecordEdit = (
  featureId: string,
  record: {
    readonly id: string;
    readonly version?: number;
    readonly [key: string]: unknown;
  }
) => {
  const { id, version } = record;
  const stored = record.payloadJson ?? record.payload;
  if (!isObject(stored) || !Number.isSafeInteger(version) || !version) {
    return null;
  }
  const input = featureId === "R05-F02" ? stored.input : stored;
  if (!isObject(input) || version < 1) {
    return null;
  }
  const draft = { ...input };
  if (featureId === "R05-F03") {
    return {
      siteSlug: input.siteSlug,
      region: input.region,
      deltas: [],
      id,
      expectedVersion: version,
    };
  }
  if (featureId === "R05-F04") {
    const { sourceName, endpointUrl, graphqlQuery } = input;
    return {
      sourceName,
      endpointUrl,
      graphqlQuery,
      fieldBindings: input.fieldBindings,
      sourceDocument: input.sourceDocument,
      id,
      expectedVersion: version,
    };
  }
  delete draft.stream;
  delete draft.streamSse;
  delete draft.simulatePoolDegraded;
  delete draft.simulateUpstreamFailure;
  return { ...draft, id, expectedVersion: version };
};
