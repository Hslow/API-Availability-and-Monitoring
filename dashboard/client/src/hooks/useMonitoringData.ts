// monitoring data hook
import { useCallback, useEffect, useRef, useState } from "react";
import { fetchEndpoints, loadChecksRange } from "../api/backend";
import type { CheckResult, MonitoredEndpoint } from "../types";
import { indexChecks, type ChecksByEndpoint } from "../utils/metrics";

export const MAX_CHECKS = 100_000;
const OVERLAP_MS = 120_000;
const INCREMENTAL_MAX_ROWS = 20_000;

export interface HistorySnapshot {
  byEndpoint: ChecksByEndpoint;
  coverageStartMs: number | null;
  truncated: boolean;
}

export interface MonitoringState extends HistorySnapshot {
  endpoints: MonitoredEndpoint[];
  checkCount: number;
  lastUpdated: Date | null;     // time of last SUCCESSFUL poll
  error: string | null;
  loading: boolean;
  isStale: boolean;
  refresh: () => Promise<void>;
  ensureHistory: (sinceMs: number) => Promise<HistorySnapshot>;
}

const isAbort = (e: unknown) => e instanceof DOMException && e.name === "AbortError";
const messageOf = (e: unknown) => (e instanceof Error ? e.message : "Unknown error");

export function useMonitoringData(
  pollMs = 30_000,
  historyMs = 24 * 3_600_000,
  maxChecks = MAX_CHECKS,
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

  // merge new checks
  const merge = (rows: CheckResult[]) => {
    let added = false;
    for (const r of rows) {
      if (store.current.has(r.id)) continue;
      store.current.set(r.id, r);
      if (r.ts > newest.current) newest.current = r.ts;
      added = true;
    }
    if (store.current.size > maxRef.current) {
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
        publish();
      }
      setEndpoints(eps);
      setLastUpdated(new Date());
      setError(null);
    } catch (e) {
      if (!isAbort(e)) setError(messageOf(e));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    const ctl = new AbortController();
    controller.current = ctl;
    const tick = () => {
      if (pollQueued.current) return;
      pollQueued.current = true;
      void enqueue(async () => { pollQueued.current = false; await pollJob(ctl.signal); });
    };
    tick();
    const timer = setInterval(tick, pollMs);
    return () => { ctl.abort(); clearInterval(timer); pollQueued.current = false; };
  }, [pollMs, enqueue]);

  // load older history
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
