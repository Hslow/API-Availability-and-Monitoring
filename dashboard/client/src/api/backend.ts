/**
 * Talks to the backend REST API (FR1) and converts its rows into the dashboard model.
 *
 * Real backend contract (Fong Jia Le's engine):
 *   GET /api/endpoints  -> every endpoint joined with its latest check
 *   GET /api/checks     -> history, NEWEST FIRST. Filters: start_date, end_date, endpoint_id.
 *                          Paging: limit (default 500, max 5000), offset.
 *   Errors              -> { error: true, message: "..." } with a 4xx/5xx status
 *
 * Because /api/checks returns only the newest 500 rows unless told otherwise, this file
 * pages through the requested date range instead of taking the default - otherwise 7-day
 * and 30-day uptime would silently be calculated from a fraction of the data.
 */
import type { CheckResult, Classification, LatestCheck, MonitoredEndpoint } from "../types";
import { DEFAULT_ALERT_THRESHOLD } from "./endpoints";

/* ---------------------------------------------------------------- raw API row shapes */
export interface ApiEndpointRow {
  endpoint_id: number;
  url: string;
  http_method: string;
  check_interval: number;
  enabled: number | boolean;          // MySQL BOOLEAN arrives as 0/1 from the list endpoint
  alert_email?: string | null;        // optional so older backends without the column still parse
  alert_threshold?: number;           // consecutive failures before an alert (backend default 3)
  status_code: number | null;
  response_time: number | null;
  classification: Classification | null;
  last_checked_at: string | null;
}

export interface ApiCheckRow {
  check_id: number;
  endpoint_id: number;
  timestamp: string;
  status_code: number | null;
  response_time: number;
  classification: Classification;
}

const CLASSIFICATIONS: readonly string[] = ["success", "4xx", "5xx", "timeout"];
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null;
const isNum = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const isNumOrNull = (v: unknown): v is number | null => v === null || isNum(v);
const isTime = (v: unknown): v is string => typeof v === "string" && !Number.isNaN(Date.parse(v));

export function isApiEndpointRow(v: unknown): v is ApiEndpointRow {
  return isObj(v) && isNum(v.endpoint_id) && typeof v.url === "string" &&
    typeof v.http_method === "string" && isNum(v.check_interval) &&
    (typeof v.enabled === "number" || typeof v.enabled === "boolean") &&
    (v.alert_email === undefined || v.alert_email === null || typeof v.alert_email === "string") &&
    isNumOrNull(v.status_code) && isNumOrNull(v.response_time) &&
    (v.classification === null || (typeof v.classification === "string" && CLASSIFICATIONS.includes(v.classification))) &&
    (v.last_checked_at === null || isTime(v.last_checked_at));
}

export function isApiCheckRow(v: unknown): v is ApiCheckRow {
  return isObj(v) && isNum(v.check_id) && isNum(v.endpoint_id) && isTime(v.timestamp) &&
    isNumOrNull(v.status_code) && isNum(v.response_time) &&
    typeof v.classification === "string" && CLASSIFICATIONS.includes(v.classification);
}

/* ------------------------------------------------------------------------- mapping */

/** Backend has no name column, so show "host/path" (e.g. jsonplaceholder.typicode.com/posts/1). */
export function deriveName(url: string): string {
  try {
    const u = new URL(url);
    const path = u.pathname === "/" ? "" : u.pathname.replace(/\/+$/, "");
    return u.host + path;
  } catch {
    return url;
  }
}

function mapLatest(row: ApiEndpointRow): LatestCheck | null {
  if (row.last_checked_at === null || row.classification === null || row.response_time === null) return null;
  return {
    timestamp: new Date(row.last_checked_at).toISOString(),
    ts: Date.parse(row.last_checked_at),
    statusCode: row.status_code,
    responseTimeMs: row.response_time,
    classification: row.classification,
    isUp: row.classification === "success",
  };
}

/** Rows -> endpoints. De-duplicates by id and makes display names unique. */
export function mapEndpoints(rows: ApiEndpointRow[]): MonitoredEndpoint[] {
  // The backend's "latest check" join can return an endpoint twice if two of its checks share
  // the same one-second timestamp. Keep the first row per endpoint so cards never duplicate.
  const seen = new Set<number>();
  const unique = rows.filter(r => (seen.has(r.endpoint_id) ? false : (seen.add(r.endpoint_id), true)));

  const baseNames = unique.map(r => deriveName(r.url));
  const counts = new Map<string, number>();
  baseNames.forEach(n => counts.set(n, (counts.get(n) ?? 0) + 1));

  return unique.map((r, i) => {
    let name = baseNames[i];
    if ((counts.get(name) ?? 0) > 1) {
      let search = "";
      try { search = new URL(r.url).search; } catch { /* keep empty */ }
      name = search ? `${name}${search}` : `${name} (#${r.endpoint_id})`;
    }
    return {
      id: r.endpoint_id,
      name,
      url: r.url,
      method: r.http_method,
      intervalSeconds: r.check_interval,
      enabled: Boolean(r.enabled),
      alertEmail: r.alert_email ? r.alert_email : null,
      alertThreshold: typeof r.alert_threshold === "number" ? r.alert_threshold : DEFAULT_ALERT_THRESHOLD,
      lastCheck: mapLatest(r),
    };
  });
}

export function mapCheck(row: ApiCheckRow): CheckResult {
  const ts = Date.parse(row.timestamp);
  return {
    id: row.check_id,
    endpointId: row.endpoint_id,
    timestamp: new Date(ts).toISOString(),
    ts,
    statusCode: row.status_code,
    responseTimeMs: row.response_time,
    classification: row.classification,
    isUp: row.classification === "success",
  };
}

/* --------------------------------------------------------------------- HTTP access */

export class BackendError extends Error {
  constructor(public readonly status: number, message: string) { super(message); }
}

async function getJson(path: string, signal?: AbortSignal): Promise<unknown> {
  const res = await fetch(path, { signal });
  if (!res.ok) {
    let detail = "";
    try { detail = ((await res.json()) as { message?: string }).message ?? ""; } catch { /* body wasn't JSON */ }
    throw new BackendError(res.status, `Backend returned HTTP ${res.status} for ${path.split("?")[0]}${detail ? `: ${detail}` : ""}`);
  }
  return res.json();
}

function expectRows<T>(data: unknown, guard: (v: unknown) => v is T, label: string): T[] {
  if (!Array.isArray(data)) throw new Error(`${label}: expected a JSON array`);
  const bad = data.findIndex(item => !guard(item));
  if (bad !== -1) throw new Error(`${label}: item #${bad} does not match the backend's documented data contract`);
  return data as T[];
}

export async function fetchEndpoints(signal?: AbortSignal): Promise<MonitoredEndpoint[]> {
  const rows = expectRows(await getJson("/api/endpoints", signal), isApiEndpointRow, "GET /api/endpoints");
  return mapEndpoints(rows);
}

/** MySQL DATETIME text in UTC - the only format the backend's start_date/end_date handle exactly. */
export function toApiDate(ms: number): string {
  return new Date(ms).toISOString().slice(0, 19).replace("T", " ");
}

export const PAGE_SIZE = 5000;   // the backend's maximum `limit`

export interface PageRequest { sinceMs: number; untilMs?: number; offset: number; signal?: AbortSignal }

export async function fetchChecksPage(req: PageRequest): Promise<CheckResult[]> {
  const params = new URLSearchParams({
    start_date: toApiDate(req.sinceMs),
    limit: String(PAGE_SIZE),
    offset: String(req.offset),
  });
  if (req.untilMs !== undefined) params.set("end_date", toApiDate(req.untilMs));
  const rows = expectRows(await getJson(`/api/checks?${params}`, req.signal), isApiCheckRow, "GET /api/checks");
  return rows.map(mapCheck);
}

export interface RangeResult { rows: CheckResult[]; truncated: boolean }

/**
 * Loads every check in [sinceMs, untilMs] by paging newest-first, stopping early once
 * `maxRows` is reached (then `truncated` is true and the OLDEST rows are the ones missing).
 * `fetchPage` is injectable so the paging logic can be tested without a network.
 */
export async function loadChecksRange(opts: {
  sinceMs: number;
  untilMs?: number;
  maxRows: number;
  signal?: AbortSignal;
  fetchPage?: (req: PageRequest) => Promise<CheckResult[]>;
}): Promise<RangeResult> {
  const fetchPage = opts.fetchPage ?? fetchChecksPage;
  const rows: CheckResult[] = [];
  let offset = 0;
  for (;;) {
    if (rows.length >= opts.maxRows) return { rows: rows.slice(0, opts.maxRows), truncated: true };
    const page = await fetchPage({ sinceMs: opts.sinceMs, untilMs: opts.untilMs, offset, signal: opts.signal });
    rows.push(...page);
    if (page.length < PAGE_SIZE) return { rows: rows.slice(0, opts.maxRows), truncated: rows.length > opts.maxRows };
    offset += PAGE_SIZE;
  }
}
