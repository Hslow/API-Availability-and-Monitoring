// Registers endpoints with the backend through its real API (POST /api/endpoints), so you can
// see data on the dashboard without typing curl commands.
//
//   node scripts/seed-endpoints.mjs                          -> scripts/demo-endpoints.json
//   node scripts/seed-endpoints.mjs scripts/demo-endpoints.local.json
//   BACKEND_URL=http://localhost:3000  API_KEY=...  (both optional)
//
// Safe to run twice: an endpoint that is already registered answers 409 and is simply skipped.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

const here = path.dirname(fileURLToPath(import.meta.url));
const file = process.argv[2] ?? path.join(here, "demo-endpoints.json");
const base = (process.env.BACKEND_URL ?? "http://localhost:3000").replace(/\/+$/, "");
const headers = { "Content-Type": "application/json", ...(process.env.API_KEY ? { "X-API-Key": process.env.API_KEY } : {}) };

const list = JSON.parse(readFileSync(file, "utf8"));
let failed = 0;
for (const ep of list) {
  try {
    const res = await fetch(`${base}/api/endpoints`, { method: "POST", headers, body: JSON.stringify(ep) });
    const body = await res.json().catch(() => ({}));
    if (res.status === 201) console.log(`  created   #${body.endpoint_id}  ${ep.url}  (every ${ep.check_interval}s)`);
    else if (res.status === 409) console.log(`  exists    ${ep.url}`);
    else { failed++; console.log(`  REJECTED  ${ep.url}  -> HTTP ${res.status}: ${[].concat(body.message ?? body.errors ?? "").join("; ")}`); }
  } catch (e) {
    failed++; console.log(`  ERROR     ${ep.url}  -> ${e.message}. Is the backend running at ${base}?`);
  }
}
process.exit(failed ? 1 : 0);
