import type { CheckResult, Classification, MonitoredEndpoint } from "./types";

let nextId = 1;
export const resetIds = () => { nextId = 1; };

export function chk(
  endpointId: number, ts: number, isUp = true, ms = 100,
  classification: Classification = isUp ? "success" : "5xx",
): CheckResult {
  return {
    id: nextId++, endpointId, ts, timestamp: new Date(ts).toISOString(),
    statusCode: classification === "timeout" ? null : isUp ? 200 : 503,
    responseTimeMs: ms, classification, isUp,
  };
}

export function ep(id: number, over: Partial<MonitoredEndpoint> = {}): MonitoredEndpoint {
  return {
    id, name: `EP${id}`, url: `https://x.test/${id}`, method: "GET",
    intervalSeconds: 300, enabled: true, alertEmail: null, alertThreshold: 3, lastCheck: null, ...over,
  };
}
