/** App shell: tabs (Status Board | Latency & SLA | Reports) + shared state. */
import { useEffect, useMemo, useState } from "react";
import { LatencyChart } from "./components/LatencyChart";
import { ReportBuilder } from "./components/ReportBuilder";
import { SlaConfigPanel } from "./components/SlaConfigPanel";
import { StaleBanner } from "./components/StaleBanner";
import { StatusBoard } from "./components/StatusBoard";
import { EmailSettingsPanel } from "./components/EmailSettingsPanel";
import { OPEN_EMAIL_SETTINGS_EVENT, getEmailSettings, type EmailSettingsStatus } from "./api/emailSettings";
import { DiscoveredPanel } from "./discovery/DiscoveredPanel";
import { useDiscovery } from "./discovery/useDiscovery";
import { monitoredKeys } from "./discovery/urls";
import { MAX_CHECKS, useMonitoringData } from "./hooks/useMonitoringData";
import type { SlaThresholds, UptimeWindow } from "./types";
import { WINDOW_MS, detectSlaBreaches } from "./utils/metrics";

type Tab = "status" | "latency" | "reports" | "discovered";
const DEFAULT_THRESHOLDS: SlaThresholds = { maxResponseTimeMs: 500, minUptimePercent: 99.5 };
const STORAGE_KEY = "sla-thresholds";
const POLL_MS = 30_000;

function loadThresholds(): SlaThresholds {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const p = JSON.parse(raw) as Partial<SlaThresholds>;
      if (typeof p.maxResponseTimeMs === "number" && typeof p.minUptimePercent === "number") {
        return { maxResponseTimeMs: p.maxResponseTimeMs, minUptimePercent: p.minUptimePercent };
      }
    }
  } catch { /* storage unavailable - use defaults */ }
  return DEFAULT_THRESHOLDS;
}

export default function App() {
  const [tab, setTab] = useState<Tab>("status");
  const [window, setWindow] = useState<UptimeWindow>("24h");
  const [thresholds, setThresholds] = useState<SlaThresholds>(loadThresholds);
  const data = useMonitoringData(POLL_MS, WINDOW_MS[window]);
  const discovery = useDiscovery();
  const discoveryOn = discovery.availability !== "off";
  const [clock, setClock] = useState(() => Date.now());
  useEffect(() => {
    if (tab !== "discovered") return;
    const id = setInterval(() => setClock(Date.now()), 1000);
    return () => clearInterval(id);
  }, [tab]);
  const monitored = useMemo(() => monitoredKeys(data.endpoints.map(e => e.url)), [data.endpoints]);
  // If discovery turns out to be switched off while its tab is open, fall back to the status board.
  useEffect(() => { if (!discoveryOn && tab === "discovered") setTab("status"); }, [discoveryOn, tab]);

  useEffect(() => {
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify(thresholds)); } catch { /* ignore */ }
  }, [thresholds]);

  const breaches = useMemo(
    () => detectSlaBreaches(data.endpoints, data.byEndpoint, thresholds, window),
    [data.endpoints, data.byEndpoint, thresholds, window],
  );

  // Email settings (the Gmail account that sends alerts): status shown in the top bar, panel on demand.
  const [emailStatus, setEmailStatus] = useState<EmailSettingsStatus | null>(null);
  const [emailOpen, setEmailOpen] = useState(false);
  useEffect(() => {
    getEmailSettings().then(setEmailStatus).catch(() => { /* older backend or offline: button still works */ });
    const open = () => setEmailOpen(true);
    globalThis.addEventListener(OPEN_EMAIL_SETTINGS_EVENT, open);
    return () => globalThis.removeEventListener(OPEN_EMAIL_SETTINGS_EVENT, open);
  }, []);

  return (
    <div className="app">
      {emailOpen && (
        <EmailSettingsPanel status={emailStatus} onClose={() => setEmailOpen(false)} onChanged={setEmailStatus} />
      )}
      <header className="topbar">
        <h1>API Monitoring Dashboard</h1>
        <nav>
          {([["status", "Status Board"], ["latency", "Latency & SLA"], ["reports", "Reports"], ["discovered", "Discovered"]] as const)
            .filter(([key]) => key !== "discovered" || discoveryOn)
            .map(([key, label]) => (
              <button key={key} className={tab === key ? "tab active" : "tab"} onClick={() => setTab(key)}>
                {label}{key === "latency" && breaches.length > 0 && <span className="badge">{breaches.length}</span>}
              </button>
            ))}
        </nav>
        <label className="field inline">Window{" "}
          <select value={window} onChange={e => setWindow(e.target.value as UptimeWindow)}>
            <option value="24h">24 hours</option><option value="7d">7 days</option><option value="30d">30 days</option>
          </select>
        </label>
        <button
          className={`email-btn ${emailStatus?.configured ? "ok" : "warn"}`}
          onClick={() => setEmailOpen(true)}
          title={emailStatus?.configured ? `Alert emails are sent from ${emailStatus.sender}` : "Alert emails are not set up yet"}
        >
          {"✉"} {emailStatus?.configured ? "Email settings" : "Set up email alerts"}
        </button>
      </header>

      <StaleBanner lastUpdated={data.lastUpdated} error={data.error} />
      {data.truncated && (
        <div className="banner" role="status">
          <strong>History limit reached.</strong> Only the newest {MAX_CHECKS.toLocaleString()} checks are held in the
          browser, so figures for long windows may cover less than the full period. Choose a shorter window or fewer / less frequent endpoints.
        </div>
      )}

      <main>
        {tab === "discovered" && discoveryOn && (
          <DiscoveredPanel
            status={discovery.status} receivedAt={discovery.receivedAt} now={clock} error={discovery.error}
            monitored={monitored} scanNow={discovery.scanNow} onRegistered={data.refresh}
          />
        )}
        {tab === "discovered" ? null : data.loading ? <p className="muted">Loading monitoring data&hellip;</p> : (
          <>
            {tab === "status" && (
              <StatusBoard
                endpoints={data.endpoints} byEndpoint={data.byEndpoint} window={window} onChanged={data.refresh}
                loadError={data.lastUpdated === null ? data.error : null} discoveryOn={discoveryOn}
              />
            )}
            {tab === "latency" && (
              <>
                <LatencyChart endpoints={data.endpoints} byEndpoint={data.byEndpoint} thresholds={thresholds} window={window} />
                <SlaConfigPanel thresholds={thresholds} onSave={setThresholds} breaches={breaches} />
              </>
            )}
            {tab === "reports" && (
              <ReportBuilder endpoints={data.endpoints} thresholds={thresholds} ensureHistory={data.ensureHistory} />
            )}
          </>
        )}
      </main>
      <footer className="muted small">
        {data.lastUpdated ? `Last updated ${data.lastUpdated.toLocaleTimeString()}` : "Not yet updated"} {"\u00B7"} refreshes every {POLL_MS / 1000} s {"\u00B7"} {data.checkCount.toLocaleString()} checks loaded
      </footer>
    </div>
  );
}
