/** FR4: response-time trend per endpoint using Chart.js (via react-chartjs-2). */
import { useMemo, useState } from "react";
import {
  CategoryScale, Chart as ChartJS, Filler, Legend, LinearScale,
  LineElement, PointElement, Tooltip,
} from "chart.js";
import { Line } from "react-chartjs-2";
import type { MonitoredEndpoint, SlaThresholds, UptimeWindow } from "../types";
import { checksInWindow, type ChecksByEndpoint } from "../utils/metrics";

// Chart.js v4 is tree-shakable: you must register what you use.
ChartJS.register(CategoryScale, LinearScale, PointElement, LineElement, Tooltip, Legend, Filler);

interface Props {
  endpoints: MonitoredEndpoint[];
  byEndpoint: ChecksByEndpoint;
  thresholds: SlaThresholds;
  window: UptimeWindow;
}

export function LatencyChart({ endpoints, byEndpoint, thresholds, window }: Props) {
  const [selectedId, setSelectedId] = useState<number | null>(null);
  // If the chosen endpoint was deleted in the backend, fall back to the first one.
  const endpointId = endpoints.some(e => e.id === selectedId) ? selectedId : endpoints[0]?.id ?? null;
  const list = endpointId === null ? null : byEndpoint.get(endpointId) ?? [];

  const data = useMemo(() => {
    if (list === null) return null;
    const points = checksInWindow(list, window);
    const labels = points.map(c => {
      const d = new Date(c.ts);
      return window === "24h"
        ? d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })
        : d.toLocaleDateString([], { month: "short", day: "numeric", hour: "2-digit" });
    });
    return {
      count: points.length,
      chart: {
        labels,
        datasets: [
          {
            label: "Response time (ms)",
            data: points.map(c => (c.isUp ? c.responseTimeMs : null)),   // gap where the check failed
            borderColor: "#1F4E79", backgroundColor: "rgba(31,78,121,0.12)",
            pointRadius: points.length > 150 ? 0 : 2, tension: 0.25, fill: true, spanGaps: false,
          },
          {
            label: `SLA limit (${thresholds.maxResponseTimeMs} ms)`,
            data: points.map(() => thresholds.maxResponseTimeMs),
            borderColor: "#C0504D", borderDash: [6, 4], pointRadius: 0, fill: false,
          },
        ],
      },
    };
  }, [list, window, thresholds.maxResponseTimeMs]);

  if (endpoints.length === 0 || !data) return <p className="muted">No data to chart yet.</p>;

  return (
    <section>
      <label className="field">
        Endpoint{" "}
        <select value={endpointId ?? ""} onChange={e => setSelectedId(Number(e.target.value))}>
          {endpoints.map(e => <option key={e.id} value={e.id}>{e.name}</option>)}
        </select>
      </label>
      <div className="chart-box">
        {data.count === 0
          ? <p className="muted">No checks recorded for this endpoint in the last {window}.</p>
          : <Line
              data={data.chart}
              options={{
                responsive: true, maintainAspectRatio: false, animation: false,
                plugins: { legend: { position: "bottom" } },
                scales: {
                  y: { beginAtZero: true, title: { display: true, text: "ms" } },
                  x: { ticks: { maxTicksLimit: 10, maxRotation: 0 } },
                },
              }}
            />}
      </div>
    </section>
  );
}
