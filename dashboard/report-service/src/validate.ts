/** Rejects malformed request bodies before any file is generated. */
import type { ReportPayload } from "./types.js";

export function validatePayload(body: unknown): { ok: true; payload: ReportPayload } | { ok: false; error: string } {
  const b = body as Partial<ReportPayload> | null;
  if (!b || typeof b !== "object") return { ok: false, error: "Request body must be a JSON object." };
  if (!b.scope || !Array.isArray(b.scope.endpointIds) || b.scope.endpointIds.length === 0)
    return { ok: false, error: "scope.endpointIds must contain at least one endpoint." };
  if (typeof b.scope.from !== "string" || typeof b.scope.to !== "string")
    return { ok: false, error: "scope.from and scope.to are required (YYYY-MM-DD)." };
  if (!b.thresholds || typeof b.thresholds.maxResponseTimeMs !== "number" || typeof b.thresholds.minUptimePercent !== "number")
    return { ok: false, error: "thresholds are required." };
  if (!Array.isArray(b.endpoints) || !Array.isArray(b.checks) || !Array.isArray(b.summary) || !Array.isArray(b.breaches))
    return { ok: false, error: "endpoints, checks, summary and breaches must be arrays." };
  if (b.checks.length === 0) return { ok: false, error: "No check data supplied for the selected scope." };
  return { ok: true, payload: b as ReportPayload };
}
