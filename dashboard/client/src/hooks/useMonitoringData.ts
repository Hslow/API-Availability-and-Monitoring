/**
 * "DataPoller" from the component diagram (Figure 4.4) - the ONLY place in the dashboard that
 * calls the backend.
 *
 * How it keeps the numbers right with the real backend:
 *  1. FIRST LOAD  : pages through /api/checks for the history window the UI needs (default 24 h).
 *  2. EVERY POLL  : refreshes /api/endpoints, then asks /api/checks only for rows newer than the
 *                   newest one already held (with a safety overlap; duplicates are discarded by
 *                   check id). So a poll transfers a handful of rows, not the whole history.
 *  3. WIDER WINDOW: if the user picks 7 d / 30 d, or a report reaches further back, only the
 *                   missing OLDER slice is fetched (ensureHistory).
 *  4. SAFETY CAP  : at most MAX_CHECKS rows are held. If a window would exceed it the newest rows
 *                   win, `truncated` becomes true and the UI says so - it never silently
 *                   pretends partial data is complete.
 *  5. FAILURES    : a failed poll keeps the last good data on screen and sets `error`/`isStale` (FR9, NFR3).
 *
 * Every network job runs through one queue, so polls, window changes and report requests can
 * never overlap or race each other.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { fetchEndpoints, loadChecksRange } from "../api/backend";
import type { CheckResult, MonitoredEndpoint } from "../types";
import { indexChecks, type ChecksByEndpoint } from "../utils/metrics";

export const MAX_CHECKS = 100_000;
const OVERLAP_MS = 120_000;           // re-ask for the last 2 minutes on every poll; duplicates are dropped
const INCREMENTAL_MAX_ROWS = 20_000;

export interface HistorySnapshot {
  byEndpoint: ChecksByEndpoint;
  /** Earliest instant (epoch ms) for which ALL checks are held, or null before the first load. */
  coverageStartMs: number | null;
  truncated: boolean;
}

export interface MonitoringState extends HistorySnapshot {
  endpoints: MonitoredEndpoint[];
  checkCount: number;
  lastUpdated: Date | null;     // time of last SUCCESSFUL poll
  error: string | null;         // message from the most recent failed job
  loading: boolean;             // true only until the first job finishes
  isStale: boolean;             // we hold older data but the latest poll failed
  /** Polls now; resolves once that poll has finished (failures are reported via `error`). */
  refresh: () => Promise<void>;
  /** Makes sure checks back to `sinceMs` are loaded; resolves with the up-to-date snapshot. */
  ensureHistory: (sinceMs: number) => Promise<HistorySnapshot>;
}

const isAbort = (e: unknown) => e instanceof DOMException && e.name === "AbortError";
const messageOf = (e: unknown) => (e instanceof Error ? e.message : "Unknown error");

export function useMonitoringData(
  pollMs = 30_000,
  historyMs = 24 * 3_600_000,
  maxChecks = MAX_CHECKS,        // overridable so the cap logic can be tested without 100,000 rows
): MonitoringState {
  const [endpoints, setEndpoints] = useState<MonitoredEndpoint[]>([]);
  const [view, setView] = useState<HistorySnapshot & { checkCount: number }>({
    byEndpoint: new Map(), coverageStartMs: null, truncated: false, checkCount: 0,
  });
  const [lastUpdated, setLastUpdated] = useState<Date | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  const store = useRef(new Map<number, CheckResult>());     // check id -> check
  const index = useRef<ChecksByEndpoint>(new Map());
  const coverage = useRef<number | null>(null);
  const newest = useRef(0);
  const truncated = useRef(false);
  const wantedHistoryMs = useRef(historyMs);
  const maxRef = useRef(maxChecks);
  maxRef.current = maxChecks;
  const controller = useRef<AbortController | null>(null);
  const queue = useRef<Promise<unknown>>(Promise.resolve());
  const pollQueued = useRef(false);

  const enqueue = useCallback(<T,>(job: () => Promise<T>): Promise<T> => {
    const run = queue.current.then(() => job());
    queue.current = run.catch(() => undefined);
    return run;
  }, []);

  const snapshot = (): HistorySnapshot => ({
    byEndpoint: index.current, coverageStartMs: coverage.current, truncated: truncated.current,
  });

  const publish = () => setView({ ...snapshot(), checkCount: store.current.size });

  /** Adds new rows; rebuilds the per-endpoint index only if something actually changed. */
  const merge = (rows: CheckResult[]) => {
    let added = false;
    for (const r of rows) {
      if (store.current.has(r.id)) continue;
      store.current.set(r.id, r);
      if (r.ts > newest.current) newest.current = r.ts;
      added = true;
    }
    if (store.current.size > maxRef.current) {              // keep live data flowing: drop the OLDEST rows
      const oldestFirst = [...store.current.values()].sort((a, b) => a.ts - b.ts || a.id - b.id);
      const drop = store.current.size - maxRef.current;
      for (let i = 0; i < drop; i++) store.current.delete(oldestFirst[i].id);
      coverage.current = oldestFirst[drop].ts;
      truncated.current = true;
      added = true;
    }
    if (added) index.current = indexChecks(store.current.values());
  };

  const loadRange = async (sinceMs: number, untilMs: number | undefined, maxRows: number, signal?: AbortSignal) => {
    if (maxRows <= 0) { truncated.current = true; return; }
    const res = await loadChecksRange({ sinceMs, untilMs, maxRows, signal });
    merge(res.rows);
    if (res.truncated) {
      truncated.current = true;
      const oldest = res.rows.reduce((m, r) => Math.min(m, r.ts), Infinity);
      if (Number.isFinite(oldest)) coverage.current = oldest;
    } else {
      coverage.current = coverage.current === null ? sinceMs : Math.min(coverage.current, sinceMs);
    }
  };

  const ensureJob = async (sinceMs: number, signal?: AbortSignal) => {
    if (coverage.current === null) {
      await loadRange(sinceMs, undefined, maxRef.current - store.current.size, signal);
    } else if (sinceMs < coverage.current && !truncated.current) {
      await loadRange(sinceMs, coverage.current, maxRef.current - store.current.size, signal);
    }
    publish();
  };

  const pollJob = async (signal: AbortSignal) => {
    try {
      const eps = await fetchEndpoints(signal);
      if (coverage.current === null) {
        await ensureJob(Date.now() - wantedHistoryMs.current, signal);
      } else {
        const since = newest.current > 0 ? newest.current - OVERLAP_MS : coverage.current;
        await loadRange(since, undefined, INCREMENTAL_MAX_ROWS, signal);
        // loadRange widens coverage to `since`, which is never older than what we already cover.
        publish();
      }
      setEndpoints(eps);
      setLastUpdated(new Date());
      setError(null);
    } catch (e) {
      if (!isAbort(e)) setError(messageOf(e));         // NOTE: held data is deliberately NOT cleared
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    const ctl = new AbortController();
    controller.current = ctl;
    const tick = () => {
      if (pollQueued.current) return;                  // at most one poll waiting at any time
      pollQueued.current = true;
      void enqueue(async () => { pollQueued.current = false; await pollJob(ctl.signal); });
    };
    tick();
    const timer = setInterval(tick, pollMs);
    return () => { ctl.abort(); clearInterval(timer); pollQueued.current = false; };
  }, [pollMs, enqueue]);

  // The UI asked for a wider window (24h -> 7d -> 30d): fetch only the missing older slice.
  useEffect(() => {
    wantedHistoryMs.current = historyMs;
    if (coverage.current === null) return;             // the first poll will load it
    void enqueue(async () => {
      try {
        await ensureJob(Date.now() - historyMs, controller.current?.signal);
        setError(null);
      } catch (e) { if (!isAbort(e)) setError(messageOf(e)); }
    });
  }, [historyMs, enqueue]);

  const ensureHistory = useCallback((sinceMs: number) => enqueue(async () => {
    try {
      await ensureJob(sinceMs, controller.current?.signal);
    } catch (e) {
      if (!isAbort(e)) setError(messageOf(e));
      throw e;
    }
    return snapshot();
  }), [enqueue]);

  const refresh = useCallback(async () => {
    const signal = controller.current?.signal;
    if (signal) await enqueue(() => pollJob(signal));
  }, [enqueue]);

  return {
    endpoints, byEndpoint: view.byEndpoint, checkCount: view.checkCount,
    coverageStartMs: view.coverageStartMs, truncated: view.truncated,
    lastUpdated, error, loading, isStale: error !== null && lastUpdated !== null,
    refresh, ensureHistory,
  };
}
