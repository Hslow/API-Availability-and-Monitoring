// dashboard types

// check result classes
export type Classification = "success" | "4xx" | "5xx" | "timeout";

// latest check
export interface LatestCheck {
  timestamp: string;          // ISO 8601, UTC
  ts: number;
  statusCode: number | null;
  responseTimeMs: number;
  classification: Classification;
  isUp: boolean;              // classification === "success"
}

export interface MonitoredEndpoint {
  id: number;
  name: string;
  url: string;
  method: string;
  intervalSeconds: number;
  enabled: boolean;
  alertEmail: string | null;
  alertThreshold: number;
  lastCheck: LatestCheck | null;
}

export interface CheckResult {
  id: number;
  endpointId: number;
  timestamp: string;          // ISO 8601, UTC
  ts: number;
  statusCode: number | null;
  responseTimeMs: number;
  classification: Classification;
  isUp: boolean;
}

// SLA settings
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

// report scope
export interface ReportScope {
  endpointIds: number[];
  from: string;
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

// report payload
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
  timeZone?: string;
}
