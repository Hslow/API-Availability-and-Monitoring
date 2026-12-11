/**
 * Request-body contract for POST /reports/pdf and /reports/csv.
 * Mirrors the "report-service payload" section of dashboard/client/src/types.ts - this folder
 * is deliberately self-contained (its own Docker image), so the shapes are copied, not imported.
 * If you change them in the client, mirror the change here.
 */

/** Why a check failed (or "success"). Stored per check by the backend. */
export type Classification = "success" | "4xx" | "5xx" | "timeout";

/** SLA settings configured by the user (FR5). */
export interface SlaThresholds {
  maxResponseTimeMs: number;
  minUptimePercent: number;
}

export interface SlaBreach {
  endpointId: number;
  endpointName: string;
  kind: "response-time" | "uptime";
  message: string;
}

export type ReportMetric = "uptime" | "avgResponse" | "slaBreaches";

/** What the user narrowed the report down to (FR6). */
export interface ReportScope {
  endpointIds: number[];
  from: string;   // YYYY-MM-DD (the user's local calendar day)
  to: string;     // YYYY-MM-DD
  metrics: ReportMetric[];
}

export interface SummaryRow {
  endpointId: number;
  endpointName: string;
  uptimePercent: number;
  avgResponseMs: number;
  maxResponseMs: number;
  totalChecks: number;
  failedChecks: number;
}

export interface ReportEndpoint { id: number; name: string; url: string }

export interface ReportCheck {
  id: number;
  endpointId: number;
  timestamp: string;
  statusCode: number | null;
  responseTimeMs: number;
  isUp: boolean;
  classification: Classification;
}

export interface ReportPayload {
  scope: ReportScope;
  thresholds: SlaThresholds;
  endpoints: ReportEndpoint[];   // only the selected ones
  checks: ReportCheck[];         // only checks inside the scope
  summary: SummaryRow[];
  breaches: SlaBreach[];
  generatedAt: string;
  /** The browser's IANA time zone (e.g. "Asia/Kuala_Lumpur"); report times are shown in it. */
  timeZone?: string;
}
