/**
 * CSV export (FR8) using json2csv 5.0.7.
 * ALL json2csv usage lives in this one file. If you later migrate to the
 * maintained "@json2csv/plainjs" package, only this file changes.
 */
import json2csv from "json2csv";
import type { ReportPayload } from "../types.js";
import { formatDeviceTime } from "../time.js";

export function buildCsv(p: ReportPayload): string {
  const nameById = new Map(p.endpoints.map(e => [e.id, e.name]));
  const rows = [...p.checks]
    .sort((a, b) => Date.parse(a.timestamp) - Date.parse(b.timestamp))
    .map(c => ({
      timestamp: formatDeviceTime(c.timestamp, p.timeZone),
      endpoint: nameById.get(c.endpointId) ?? `#${c.endpointId}`,
      status: c.isUp ? "UP" : "DOWN",
      result: c.classification,        // success | 4xx | 5xx | timeout, as recorded by the backend
      statusCode: c.statusCode ?? "",
      responseTimeMs: c.responseTimeMs,
    }));

  const parser = new json2csv.Parser({
    fields: [
      { label: "Timestamp", value: "timestamp" },
      { label: "Endpoint", value: "endpoint" },
      { label: "Status", value: "status" },
      { label: "Result", value: "result" },
      { label: "HTTP status code", value: "statusCode" },
      { label: "Response time (ms)", value: "responseTimeMs" },
    ],
    withBOM: true,   // lets Excel open UTF-8 correctly
  });
  return parser.parse(rows);
}
