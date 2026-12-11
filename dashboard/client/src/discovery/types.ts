/** Mirrors the monitor's GET /api/status response (server/src/monitor.ts). */
export type Health = "up" | "slow" | "error" | "down";
export type ServiceKind = "api" | "web" | "http";

export interface EndpointView {
  path: string;
  url: string;
  mode: "alive" | "strict";
  health: Health;
  statusCode: number | null;
  ms: number | null;
  note?: string;
  uptimePercent: number | null;
  checks: number;
  since: number;
  spark: (number | null)[];
}
export interface ServiceView {
  port: number;
  host: string;
  url: string;
  kind: ServiceKind;
  server?: string;
  health: Health;
  firstSeen: number;
  lastSeen: number | null;
  endpoints: EndpointView[];
}
export interface StatusView {
  now: number;
  startedAt: number;
  intervalSeconds: number;
  scanning: boolean;
  nextScanAt: number | null;
  lastScan: { startedAt: number; finishedAt: number; durationMs: number; portsScanned: number; portsOpen: number } | null;
  summary: { services: number; endpoints: number; up: number; slow: number; error: number; down: number };
  services: ServiceView[];
}
