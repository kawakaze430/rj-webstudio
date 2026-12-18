/**
 * Explicit REST HTTP Resource Route Contract
 * - Contract ID: OWN-14 (`contracts.telemetry.otel.v1`)
 * - Endpoint: `/api/v2/rj_webstudio/r07-telemetry-error-usage-metering-hook`
 * - Ownership: THIN-ADAPTER (Owner: R07, [SES-5], reuse R05-E003)
 * - Methods:
 *   - GET: Retrieve tenant-scoped `rj_webstudio_telemetry_slo_windows_f11` aggregates and ring buffer stats.
 *   - POST: Ingest `OWN-14` telemetry, error, and usage metering events with ReBAC isolation,
 *           adaptive head/tail sampling, idempotency protection, and degraded ring-buffer fallback.
 */
import { handleR07TelemetryRequest } from "../../../../telemetry/otel/r07_telemetry_error_usage_metering_hook_adapter";

interface RouteRequestArgs {
  readonly request: Request;
}

export const loader = async ({
  request,
}: RouteRequestArgs): Promise<Response> => {
  return handleR07TelemetryRequest(request);
};

export const action = async ({
  request,
}: RouteRequestArgs): Promise<Response> => {
  return handleR07TelemetryRequest(request);
};
