// Limit the decoded body, including requests without a Content-Length header.
// Large binary assets use the existing upload flow, outside the JSON API.
export const maxMutationBytes = 1024 * 1024;

type InvalidRequest = {
  status: 400 | 413 | 415;
  code: string;
};

type Mutation = {
  key: string;
  payload: object | null;
  query: string;
  method: string;
};

export const readMutation = async (
  request: Request
): Promise<InvalidRequest | Mutation | null> => {
  const method = request.method;
  if (method === "GET" || method === "HEAD") {
    return null;
  }
  const header = request.headers.get("idempotency-key");
  const key = header?.trim() ?? "";
  const required = header !== null || method === "POST";
  if ((required && !key) || key.length > 200) {
    return { status: 400, code: "INVALID_IDEMPOTENCY_KEY" };
  }
  const params = new URL(request.url).searchParams;
  params.delete("workspaceId");
  params.delete("_data");
  params.sort();
  const query = params.toString();
  if (method === "DELETE" && !request.body) {
    return { key, method, query, payload: null };
  }
  const mime = request.headers.get("content-type")?.split(";")[0];
  if (mime?.trim().toLowerCase() !== "application/json") {
    return { status: 415, code: "JSON_REQUIRED" };
  }
  if (Number(request.headers.get("content-length")) > maxMutationBytes) {
    return { status: 413, code: "PAYLOAD_TOO_LARGE" };
  }
  const reader = request.clone().body?.getReader();
  if (!reader) {
    return { status: 400, code: "INVALID_JSON" };
  }
  try {
    let bytes = 0;
    let text = "";
    const decoder = new TextDecoder("utf-8", { fatal: true });
    for (;;) {
      const { done, value } = await reader.read();
      if (done) {
        break;
      }
      bytes += value.byteLength;
      if (bytes > maxMutationBytes) {
        // The original request owns the other branch of the tee.
        void reader.cancel();
        return { status: 413, code: "PAYLOAD_TOO_LARGE" };
      }
      text += decoder.decode(value, { stream: true });
    }
    const payload: unknown = JSON.parse(text + decoder.decode());
    if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
      return { status: 400, code: "INVALID_JSON_OBJECT" };
    }
    if (
      "simulateUpstreamFailure" in payload ||
      "simulatePoolDegraded" in payload
    ) {
      return { status: 400, code: "UNSUPPORTED_CONTROL_FIELD" };
    }
    return { key, method, query, payload };
  } catch {
    return { status: 400, code: "INVALID_JSON" };
  } finally {
    reader.releaseLock();
  }
};
