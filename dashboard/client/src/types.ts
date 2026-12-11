/**
 * Data model used INSIDE the dashboard.
 *
 * The backend's JSON uses snake_case column names (endpoint_id, response_time,
 * classification ...) and has no display name or "isUp" flag. `api/backend.ts` converts
 * those rows into the shapes below exactly once, at the edge, so every component and
 * calculation works with one clean model. If the backend's JSON ever changes, only
 * `api/backend.ts` needs updating (NFR5).
 */

/** The four result classes the backend stores for every health check. */
export type Classification = "success" | "4xx" | "5xx" | "timeout";

/** The most recent check of an endpoint, as joined onto GET /api/endpoints. */
export interface LatestCheck {
  timestamp: string;          // ISO 8601, UTC
  ts: number;                 // same instant as epoch milliseconds
  statusCode: number | null;  // null when the request never got a response
  responseTimeMs: number;
  classification: Classification;
  isUp: boolean;              // classification === "success"
}

export interface MonitoredEndpoint {
  id: number;
  name: string;               // derived from the URL - the backend has no name column
  url: string;
  method: string;
  intervalSeconds: number;
  enabled: boolean;           // false = monitoring paused in the backend
  alertEmail: string | null;  // where failure alerts for this endpoint are emailed
  alertThreshold: number;     // consecutive failed checks before an alert is raised (default 3)
  lastCheck: LatestCheck | null;
}

export interface CheckResult {
  id: number;
  endpointId: number;
  timestamp: string;          // ISO 8601, UTC
  ts: number;                 // epoch ms, parsed once so calculations never re-parse strings
  statusCode: number | null;
  responseTimeMs: number;
  classification: Classification;
  isUp: boolean;
}

/** SLA settings configured by the user (FR5). */
export interface SlaThresholds {
  maxResponseTimeMs: number;
  minUptimePercent: number;
}

export type UptimeWindow = "24h" | "7d" | "30d";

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

/* ------------------------------------------------------------------------------------
 * What is sent to the report-service. It is a deliberately small, stable shape of its own
 * (no `ts`, no `lastCheck`), so the report-service never depends on the backend's schema.
 * --------------------------------------------------------------------------------- */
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
