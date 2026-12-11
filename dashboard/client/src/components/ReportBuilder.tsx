/**
 * FR6 + FR7 + FR8: the user narrows the scope (endpoints, dates, metrics), then generates a
 * PDF or CSV. The data comes from the dashboard's own state and is sent to the report-service.
 * If the chosen dates reach further back than what is loaded, the DataPoller first fetches the
 * missing older slice from the backend - the report-service itself never calls the backend.
 */
import { useState } from "react";
import { downloadReport } from "../api/reports";
import type { HistorySnapshot } from "../hooks/useMonitoringData";
import type {
  MonitoredEndpoint, ReportMetric, ReportPayload, ReportScope, SlaThresholds,
} from "../types";
import { breachesForSummary, filterByScope, scopeBounds, summarise, toReportCheck } from "../utils/metrics";

interface Props {
  endpoints: MonitoredEndpoint[];
  thresholds: SlaThresholds;
  ensureHistory: (sinceMs: number) => Promise<HistorySnapshot>;
}

const ymd = (d: Date) => {                       // the user's LOCAL calendar day, not UTC
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
};
const METRICS: { key: ReportMetric; label: string }[] = [
  { key: "uptime", label: "Uptime %" },
  { key: "avgResponse", label: "Avg. response time" },
  { key: "slaBreaches", label: "SLA breaches" },
];

export function ReportBuilder({ endpoints, thresholds, ensureHistory }: Props) {
  const today = new Date();
  const [ids, setIds] = useState<number[]>([]);
  const [from, setFrom] = useState(ymd(new Date(today.getTime() - 7 * 864e5)));
  const [to, setTo] = useState(ymd(today));
  const [metrics, setMetrics] = useState<ReportMetric[]>(["uptime", "avgResponse", "slaBreaches"]);
  const [busy, setBusy] = useState<"pdf" | "csv" | null>(null);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);

  const toggle = <T,>(list: T[], v: T) => list.includes(v) ? list.filter(x => x !== v) : [...list, v];

  const dateError = from > to ? "'From' date must not be after 'To' date." : null;
  const canGenerate = ids.length > 0 && metrics.length > 0 && !dateError && busy === null;

  async function generate(format: "pdf" | "csv") {
    const selected = endpoints.filter(e => ids.includes(e.id));      // ignore endpoints deleted since ticking
    const scope: ReportScope = { endpointIds: selected.map(e => e.id), from, to, metrics };
    setBusy(format); setMessage(null);
    try {
      const { fromMs } = scopeBounds(scope);
      const snap = await ensureHistory(fromMs);                      // loads older history only if needed
      const scoped = filterByScope(snap.byEndpoint, scope);
      if (scoped.length === 0) {
        setMessage({ ok: false, text: "No check data exists for that selection. Widen the date range or pick other endpoints." });
        return;
      }
      const summary = summarise(selected, scoped);
      const payload: ReportPayload = {
        scope, thresholds,
        endpoints: selected.map(e => ({ id: e.id, name: e.name, url: e.url })),
        checks: scoped.map(toReportCheck), summary,
        breaches: breachesForSummary(summary, thresholds),
        generatedAt: new Date().toISOString(),
        timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      };
      await downloadReport(format, payload);
      const partial = snap.coverageStartMs !== null && fromMs < snap.coverageStartMs;
      setMessage(partial
        ? { ok: false, text: `${format.toUpperCase()} downloaded, but the dashboard's history limit was reached: data before ${new Date(snap.coverageStartMs!).toLocaleString()} is NOT included.` }
        : { ok: true, text: `${format.toUpperCase()} report downloaded (${scoped.length} checks).` });
    } catch (err) {
      setMessage({ ok: false, text: err instanceof Error ? err.message : "Report generation failed." });
    } finally { setBusy(null); }
  }

  return (
    <section className="two-col">
      <div className="panel">
        <h3>1. Select endpoints</h3>
        <div className="row">
          <button className="link" onClick={() => setIds(endpoints.map(e => e.id))}>Select all</button>
          <button className="link" onClick={() => setIds([])}>Clear</button>
        </div>
        {endpoints.map(e => (
          <label key={e.id} className="check">
            <input type="checkbox" checked={ids.includes(e.id)}
                   onChange={() => setIds(toggle(ids, e.id))} /> {e.name}{!e.enabled && <span className="muted"> (paused)</span>}
          </label>
        ))}
      </div>
      <div className="panel">
        <h3>2. Date range &amp; metrics</h3>
        <label className="field">From
          <input type="date" value={from} max={to} onChange={e => setFrom(e.target.value)} /></label>
        <label className="field">To
          <input type="date" value={to} min={from} onChange={e => setTo(e.target.value)} /></label>
        {dateError && <p className="error">{dateError}</p>}
        {METRICS.map(m => (
          <label key={m.key} className="check">
            <input type="checkbox" checked={metrics.includes(m.key)}
                   onChange={() => setMetrics(toggle(metrics, m.key))} /> {m.label}
          </label>
        ))}
      </div>
      <div className="panel wide">
        <h3>3. Generate</h3>
        <div className="row">
          <button disabled={!canGenerate} onClick={() => void generate("pdf")}>
            {busy === "pdf" ? "Working\u2026" : "Generate PDF"}
          </button>
          <button className="secondary" disabled={!canGenerate} onClick={() => void generate("csv")}>
            {busy === "csv" ? "Working\u2026" : "Generate CSV"}
          </button>
        </div>
        {ids.length === 0 && <p className="muted">Select at least one endpoint to enable export.</p>}
        {message && <p className={message.ok ? "ok" : "error"} role="status">{message.text}</p>}
      </div>
    </section>
  );
}
