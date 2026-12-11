import type { EndpointView, ServiceView, StatusView } from "./types";

export const NOW = 1_800_000_000_000;

export const endpoint = (over: Partial<EndpointView> = {}): EndpointView => ({
  path: "/health", url: "http://localhost:3101/health", mode: "strict", health: "up", statusCode: 200, ms: 12,
  uptimePercent: 100, checks: 20, since: NOW - 600_000, spark: [10, 12, 11, 14, 12], ...over,
});

export const service = (over: Partial<ServiceView> = {}): ServiceView => ({
  port: 3101, host: "127.0.0.1", url: "http://localhost:3101/", kind: "api", health: "up",
  firstSeen: NOW - 3_600_000, lastSeen: NOW - 1000, endpoints: [endpoint()], ...over,
});

export const status = (over: Partial<StatusView> = {}): StatusView => ({
  now: NOW, startedAt: NOW - 7_200_000, intervalSeconds: 30, scanning: false, nextScanAt: NOW + 20_000,
  lastScan: { startedAt: NOW - 10_000, finishedAt: NOW - 8_000, durationMs: 2000, portsScanned: 7004, portsOpen: 4 },
  summary: { services: 1, endpoints: 1, up: 1, slow: 0, error: 0, down: 0 },
  services: [service()], ...over,
});
