// metric calculations
import type {
  CheckResult, MonitoredEndpoint, ReportCheck, ReportScope, SlaBreach,
  SlaThresholds, SummaryRow, UptimeWindow,
} from "../types";

export const WINDOW_MS: Record<UptimeWindow, number> = {
  "24h": 24 * 3_600_000,
  "7d": 7 * 24 * 3_600_000,
  "30d": 30 * 24 * 3_600_000,
};

export type ChecksByEndpoint = Map<number, CheckResult[]>;

const round2 = (n: number) => Math.round(n * 100) / 100;

// group checks by endpoint
export function indexChecks(checks: Iterable<CheckResult>): ChecksByEndpoint {
  const byEndpoint: ChecksByEndpoint = new Map();
  for (const c of checks) {
    const list = byEndpoint.get(c.endpointId);
    if (list) list.push(c); else byEndpoint.set(c.endpointId, [c]);
  }
  for (const list of byEndpoint.values()) list.sort((a, b) => a.ts - b.ts || a.id - b.id);
  return byEndpoint;
}

// binary search
function firstIndexAtOrAfter(list: CheckResult[], sinceMs: number): number {
  let lo = 0, hi = list.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (list[mid].ts < sinceMs) lo = mid + 1; else hi = mid;
  }
  return lo;
}

export function sliceSince(list: CheckResult[], sinceMs: number): CheckResult[] {
  return list.slice(firstIndexAtOrAfter(list, sinceMs));
}

export function sliceBetween(list: CheckResult[], fromMs: number, toMs: number): CheckResult[] {
  const start = firstIndexAtOrAfter(list, fromMs);
  const end = firstIndexAtOrAfter(list, toMs + 1);   // first index strictly after toMs
  return list.slice(start, end);
}

// checks in time window
export function checksInWindow(list: CheckResult[], window: UptimeWindow, now = Date.now()): CheckResult[] {
  return sliceSince(list, now - WINDOW_MS[window]);
}

// uptime percentage
export function calcUptimePercent(list: CheckResult[], window: UptimeWindow, now = Date.now()): number | null {
  const inWindow = checksInWindow(list, window, now);
  if (inWindow.length === 0) return null;
  return round2((inWindow.filter(c => c.isUp).length / inWindow.length) * 100);
}

// average response time
export function avgResponseMs(list: CheckResult[]): number {
  const ok = list.filter(c => c.isUp);
  if (ok.length === 0) return 0;
  return Math.round(ok.reduce((s, c) => s + c.responseTimeMs, 0) / ok.length);
}

// SLA breaches
export function detectSlaBreaches(
  endpoints: MonitoredEndpoint[], byEndpoint: ChecksByEndpoint,
  thresholds: SlaThresholds, window: UptimeWindow, now = Date.now(),
): SlaBreach[] {
  const out: SlaBreach[] = [];
  for (const e of endpoints) {
    if (!e.enabled) continue;
    const list = byEndpoint.get(e.id) ?? [];
    const inWindow = checksInWindow(list, window, now);
    if (inWindow.length === 0) continue;
    const avg = avgResponseMs(inWindow);
    if (avg > thresholds.maxResponseTimeMs) {
      out.push({
        endpointId: e.id, endpointName: e.name, kind: "response-time",
        message: `Avg response ${avg} ms exceeds ${thresholds.maxResponseTimeMs} ms (${window})`,
      });
    }
    const up = calcUptimePercent(list, window, now);
    if (up !== null && up < thresholds.minUptimePercent) {
      out.push({
        endpointId: e.id, endpointName: e.name, kind: "uptime",
        message: `Uptime ${up}% is below ${thresholds.minUptimePercent}% (${window})`,
      });
    }
  }
  return out;
}

// report date range
export function scopeBounds(scope: Pick<ReportScope, "from" | "to">): { fromMs: number; toMs: number } {
  return {
    fromMs: Date.parse(`${scope.from}T00:00:00`),
    toMs: Date.parse(`${scope.to}T23:59:59.999`),
  };
}

// filter by scope
export function filterByScope(byEndpoint: ChecksByEndpoint, scope: ReportScope): CheckResult[] {
  const { fromMs, toMs } = scopeBounds(scope);
  const out: CheckResult[] = [];
  for (const id of scope.endpointIds) {
    const list = byEndpoint.get(id);
    if (list) out.push(...sliceBetween(list, fromMs, toMs));
  }
  return out;
}

// report summary
export function summarise(endpoints: MonitoredEndpoint[], scoped: CheckResult[]): SummaryRow[] {
  return endpoints.map(e => {
    const list = scoped.filter(c => c.endpointId === e.id);
    const okList = list.filter(c => c.isUp);
    return {
      endpointId: e.id,
      endpointName: e.name,
      uptimePercent: list.length ? round2((okList.length / list.length) * 100) : 0,
      avgResponseMs: avgResponseMs(list),
      maxResponseMs: okList.length ? okList.reduce((m, c) => Math.max(m, c.responseTimeMs), 0) : 0,
      totalChecks: list.length,
      failedChecks: list.length - okList.length,
    };
  });
}

// report SLA breaches
export function breachesForSummary(summary: SummaryRow[], thresholds: SlaThresholds): SlaBreach[] {
  const out: SlaBreach[] = [];
  for (const s of summary) {
    if (s.totalChecks === 0) continue;
    if (s.avgResponseMs > thresholds.maxResponseTimeMs) {
      out.push({ endpointId: s.endpointId, endpointName: s.endpointName, kind: "response-time",
        message: `Avg response ${s.avgResponseMs} ms exceeds ${thresholds.maxResponseTimeMs} ms` });
    }
    if (s.uptimePercent < thresholds.minUptimePercent) {
      out.push({ endpointId: s.endpointId, endpointName: s.endpointName, kind: "uptime",
        message: `Uptime ${s.uptimePercent}% is below ${thresholds.minUptimePercent}%` });
    }
  }
  return out;
}

// report check format
export function toReportCheck(c: CheckResult): ReportCheck {
  return {
    id: c.id, endpointId: c.endpointId, timestamp: c.timestamp, statusCode: c.statusCode,
    responseTimeMs: c.responseTimeMs, isUp: c.isUp, classification: c.classification,
  };
}
