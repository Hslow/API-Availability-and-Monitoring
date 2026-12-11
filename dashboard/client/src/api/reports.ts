/**
 * Sends the ALREADY-FETCHED data to the report-service (FR7, FR8).
 * Note: this file never calls the backend - only the report-service.
 */
import type { ReportPayload } from "../types";

export async function downloadReport(
  format: "pdf" | "csv", payload: ReportPayload,
): Promise<void> {
  const res = await fetch(`/reports/${format}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    let detail = "";
    try { detail = ((await res.json()) as { error?: string }).error ?? ""; } catch { /* ignore */ }
    throw new Error(`Report service returned HTTP ${res.status}. ${detail}`.trim());
  }
  const blob = await res.blob();
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `api-health-report-${payload.scope.from}_to_${payload.scope.to}.${format}`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}
