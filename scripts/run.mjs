// One launcher for the whole combined product. Cross-platform (Windows / macOS / Linux), no
// extra tools. It exists so that the settings that make the three parts work TOGETHER are set
// in exactly one place, and so a wrong setup produces a plain-English message, not a stack trace.
//
//   node scripts/run.mjs start   -> built dashboard, everything on http://127.0.0.1:3000
//   node scripts/run.mjs dev     -> hot-reload dashboard on http://localhost:5173
//   node scripts/run.mjs doctor  -> checks Node, installs, .env, database, ports; changes nothing
//
// Settings you did NOT put in backend/.env get these defaults (anything you set there wins):
//   HOST=127.0.0.1                 backend reachable from THIS computer only
//   ALLOW_LOOPBACK_TARGETS=true    backend may monitor 127.x / ::1 (never LAN or cloud-metadata)
//   DISCOVERY_URL=http://127.0.0.1:4100
//   REPORT_SERVICE_URL=http://127.0.0.1:5000
import { spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import net from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const isWin = process.platform === "win32";
const npm = isWin ? "npm.cmd" : "npm";
const node = process.execPath;
const mode = process.argv[2] ?? "start";

const c = (code, s) => (process.stdout.isTTY ? `\x1b[${code}m${s}\x1b[0m` : s);
const ok = s => console.log(`  ${c(32, "✔")} ${s}`);
const bad = s => console.log(`  ${c(31, "✖")} ${s}`);
const warn = s => console.log(`  ${c(33, "!")} ${s}`);

/** Minimal .env reader (KEY=VALUE, # comments). Enough for backend/.env; no dependency. */
export function parseEnv(text) {
  const out = {};
  for (const line of text.split(/\r?\n/)) {
    const m = /^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/.exec(line);
    if (!m || line.trim().startsWith("#")) continue;
    out[m[1]] = m[2].replace(/^(['"])(.*)\1$/, "$2");
  }
  return out;
}

export function buildEnv(fileEnv, procEnv = process.env) {
  const defaults = {
    HOST: "127.0.0.1",
    ALLOW_LOOPBACK_TARGETS: "true",
    DISCOVERY_URL: `http://127.0.0.1:${procEnv.DISCOVERY_PORT || 4100}`,
    REPORT_SERVICE_URL: `http://127.0.0.1:${procEnv.REPORT_PORT || 5000}`,
  };
  const env = { ...procEnv };
  for (const [k, v] of Object.entries(defaults)) {
    // a value set by the user (in the shell or in backend/.env) wins; a blank one counts as unset
    if (!(procEnv[k] ?? "").trim() && !(fileEnv[k] ?? "").trim()) env[k] = v;
  }
  return env;
}

/** Discovery tuning knobs may be written in backend/.env, so there is ONE settings file to edit. */
export const DISCOVERY_KEYS = ["SCAN_PORTS", "INTERVAL_SECONDS", "SLOW_MS", "CHECK_TIMEOUT_MS", "CONNECT_TIMEOUT_MS", "HISTORY_SIZE", "FORGET_AFTER_MINUTES"];
export function discoveryEnv(fileEnv, procEnv = process.env) {
  const out = {};
  for (const k of DISCOVERY_KEYS) if (!(procEnv[k] ?? "").trim() && (fileEnv[k] ?? "").trim()) out[k] = fileEnv[k];
  return out;
}

const envFile = path.join(root, "backend", ".env");
const fileEnv = existsSync(envFile) ? parseEnv(readFileSync(envFile, "utf8")) : {};
const env = buildEnv(fileEnv);
const port = Number(fileEnv.PORT || env.PORT || 3000);

function portFree(p, host = "127.0.0.1") {
  return new Promise(resolve => {
    const s = net.createServer();
    s.once("error", () => resolve(false));
    s.once("listening", () => s.close(() => resolve(true)));
    s.listen(p, host);
  });
}
function canConnect(p, host, ms = 1500) {
  return new Promise(resolve => {
    const s = net.connect({ port: p, host });
    const done = v => { s.destroy(); resolve(v); };
    s.setTimeout(ms, () => done(false));
    s.once("connect", () => done(true));
    s.once("error", () => done(false));
  });
}

function run(label, cmd, args, cwd, extraEnv = {}) {
  const p = spawn(cmd, args, { cwd, env: { ...env, ...extraEnv }, stdio: ["ignore", "pipe", "pipe"], shell: isWin && cmd.endsWith(".cmd") });
  const tag = c(36, `[${label}]`.padEnd(11));
  const pipe = (stream, out) => {
    let buf = "";
    stream.on("data", d => {
      buf += d.toString();
      let i;
      while ((i = buf.indexOf("\n")) >= 0) { out.write(`${tag} ${buf.slice(0, i).replace(/\r$/, "")}\n`); buf = buf.slice(i + 1); }
    });
  };
  pipe(p.stdout, process.stdout);
  pipe(p.stderr, process.stderr);
  return p;
}

function buildStep(label, args, cwd) {
  return new Promise((resolve, reject) => {
    console.log(c(1, `\n> ${label}`));
    const p = spawn(args[0], args.slice(1), { cwd, env, stdio: "inherit", shell: isWin && args[0].endsWith(".cmd") });
    p.on("exit", code => (code === 0 ? resolve() : reject(new Error(`${label} failed (exit ${code})`))));
  });
}

async function preflight({ needBuild }) {
  const problems = [];
  const major = Number(process.versions.node.split(".")[0]);
  if (major < 22) problems.push(`Node.js ${process.versions.node} is too old - install Node.js 24 LTS from https://nodejs.org (22.12 or newer works).`);
  const need = ["backend", "discovery", "dashboard/client", "dashboard/report-service"];
  for (const d of need) if (!existsSync(path.join(root, d, "node_modules"))) problems.push(`Dependencies are missing in ${d}. Run:  npm run install:all`);
  if (!existsSync(envFile)) problems.push("backend/.env does not exist. Copy backend/.env.example to backend/.env (see the README, step 3).");
  if (existsSync(envFile)) {
    const dbHost = fileEnv.DB_HOST || "localhost";
    const dbPort = Number(fileEnv.DB_PORT || 3306);
    if (!(await canConnect(dbPort, dbHost === "mysql" ? "127.0.0.1" : dbHost))) {
      problems.push(`MySQL is not answering on ${dbHost}:${dbPort}. Start it first (README step 4: "npm run db:up" with Docker, or your installed MySQL), and check DB_HOST in backend/.env (use 127.0.0.1, not "mysql", when you run without Docker).`);
    }
  }
  const ports = [[port, "backend + dashboard (PORT in backend/.env)"], [Number(process.env.REPORT_PORT || 5000), "report service (REPORT_PORT)"], [Number(process.env.DISCOVERY_PORT || 4100), "local discovery (DISCOVERY_PORT)"]];
  if (mode === "dev") ports.push([5173, "dashboard dev server"]);
  for (const [p, what] of ports) if (!(await portFree(p))) problems.push(`Port ${p} is already in use (${what}). Close the other program or the previous run of this one, then retry.`);
  void needBuild;
  return problems;
}

async function doctor() {
  console.log(c(1, "\nCombined API Monitoring System - setup check\n"));
  const problems = await preflight({ needBuild: false });
  const major = Number(process.versions.node.split(".")[0]);
  (major >= 22 ? ok : bad)(`Node.js ${process.versions.node}`);
  for (const d of ["backend", "discovery", "dashboard/client", "dashboard/report-service"]) (existsSync(path.join(root, d, "node_modules")) ? ok : bad)(`dependencies installed in ${d}`);
  (existsSync(envFile) ? ok : bad)("backend/.env present");
  if (existsSync(path.join(root, "backend", "public", "index.html"))) ok("dashboard is built (npm start will reuse nothing; it rebuilds)"); else warn("dashboard not built yet - normal before the first `npm start`");
  const pw = fileEnv.DB_PASSWORD;
  if (pw === "change_me" || !pw) warn("DB_PASSWORD is still the example value - fine on your own computer, change it for anything shared");
  console.log("");
  if (problems.length) { problems.forEach(p => bad(p)); console.log(`\n${problems.length} problem(s) found.\n`); process.exit(1); }
  ok("everything needed is in place. Run:  npm start\n");
}

async function main() {
  if (mode === "doctor") return doctor();
  if (!["start", "dev"].includes(mode)) { console.error(`Unknown mode "${mode}". Use start, dev or doctor.`); process.exit(2); }

  const problems = await preflight({ needBuild: mode === "start" });
  if (problems.length) {
    console.log(c(31, "\nCannot start yet:\n"));
    problems.forEach((p, i) => console.log(`  ${i + 1}. ${p}`));
    console.log("\nTip: `npm run doctor` re-checks all of this without starting anything.\n");
    process.exit(1);
  }

  if (mode === "start") {
    await buildStep("Building the dashboard", [npm, "run", "build", "--prefix", "dashboard/client"], root);
    await buildStep("Copying the dashboard into the backend", [node, "scripts/copy-dist.mjs"], root);
    await buildStep("Building the report service", [npm, "run", "build", "--prefix", "dashboard/report-service"], root);
    await buildStep("Building the local-discovery service", [npm, "run", "build", "--prefix", "discovery"], root);
  }

  const procs = [];
  const dev = mode === "dev";
  procs.push(run("backend", npm, ["run", dev ? "dev" : "start"], path.join(root, "backend")));
  procs.push(run("reports", npm, ["run", dev ? "dev" : "start"], path.join(root, "dashboard", "report-service"), { PORT: String(process.env.REPORT_PORT || 5000), HOST: "127.0.0.1" }));
  procs.push(run("discovery", npm, ["run", dev ? "dev" : "start"], path.join(root, "discovery"), { ...discoveryEnv(fileEnv), PORT: String(process.env.DISCOVERY_PORT || 4100) }));
  if (dev) procs.push(run("dashboard", npm, ["run", "dev"], path.join(root, "dashboard", "client"), { BACKEND_URL: `http://127.0.0.1:${port}`, REPORT_SERVICE_URL: `http://127.0.0.1:${process.env.REPORT_PORT || 5000}` }));

  const url = dev ? "http://localhost:5173" : `http://127.0.0.1:${port}`;
  console.log(c(1, `\nStarting... open ${url}  (Ctrl+C stops everything)\n`));

  let stopping = false;
  const stopAll = (code = 0) => {
    if (stopping) return;
    stopping = true;
    for (const p of procs) { try { isWin ? spawn("taskkill", ["/pid", String(p.pid), "/T", "/F"]) : p.kill("SIGTERM"); } catch { /* already gone */ } }
    setTimeout(() => process.exit(code), 1500).unref();
  };
  process.on("SIGINT", () => stopAll(0));
  process.on("SIGTERM", () => stopAll(0));
  // If any part dies on its own, stop the rest and say which one - half a system is confusing.
  procs.forEach((p, i) => p.on("exit", code => {
    if (stopping) return;
    const name = ["backend", "report service", "local discovery", "dashboard dev server"][i];
    console.error(c(31, `\nThe ${name} stopped (exit ${code}). Stopping everything. Scroll up for the reason.\n`));
    stopAll(1);
  }));
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(e => { console.error(c(31, `\n${e.message}\n`)); process.exit(1); });
}
