// demo APIs
import http from "node:http";
import net from "node:net";

const HOST = "127.0.0.1";
const sleep = ms => new Promise(r => setTimeout(r, ms));
const json = (res, code, body) => { res.writeHead(code, { "Content-Type": "application/json" }); res.end(JSON.stringify(body)); };
const servers = [];

function serve(port, name, handler) {
  const s = http.createServer(handler);
  s.on("error", e => console.error(`  ! could not start ${name} on ${port}: ${e.code === "EADDRINUSE" ? "port already in use" : e.message}`));
  s.listen(port, HOST);
  servers.push(s);
  return s;
}

serve(3101, "healthy-api", (q, res) => {
  if (q.url === "/health" || q.url === "/api/status") return json(res, 200, { status: "ok", service: "healthy-api" });
  json(res, 404, { error: "not found" });
});
serve(3102, "slow-api", async (q, res) => {
  if (q.url === "/health") { await sleep(1500); return json(res, 200, { status: "ok (slowly)" }); }
  json(res, 404, { error: "not found" });
});
serve(3103, "login-api", (_q, res) => { res.setHeader("WWW-Authenticate", "Bearer"); json(res, 401, { error: "login required" }); });
serve(3104, "failing-api", (q, res) => {
  if (q.url === "/health") return json(res, 500, { status: "database unreachable" });
  json(res, 200, { name: "failing-api" });
});
serve(3105, "website", (_q, res) => { res.writeHead(200, { "Content-Type": "text/html" }); res.end("<!doctype html><title>demo site</title><div id=root></div>"); });

const upMs = Number(process.env.FLAKY_UP_SECONDS ?? 75) * 1000;
const downMs = Number(process.env.FLAKY_DOWN_SECONDS ?? 45) * 1000;
let flaky = null;
const startFlaky = () => {
  flaky = http.createServer((q, res) => (q.url === "/health" ? json(res, 200, { status: "ok" }) : json(res, 404, {})));
  flaky.listen(3106, HOST);
};
(async () => {
  for (;;) {
    startFlaky(); console.log("  flaky-api (3106): UP");
    await sleep(upMs);
    flaky.closeAllConnections(); flaky.close(); console.log("  flaky-api (3106): CRASHED");
    await sleep(downMs);
  }
})();

const tcp = net.createServer(sock => { sock.on("error", () => {}); sock.write("220 pretend-database ready\r\n"); });
tcp.listen(3107, HOST);

console.log("Demo APIs running (127.0.0.1 only):");
for (const [p, n, what] of [[3101, "healthy-api", "UP"], [3102, "slow-api", "SLOW"], [3103, "login-api", "UP (needs a login)"],
  [3104, "failing-api", "ERROR"], [3105, "website", "web page"], [3106, "flaky-api", "goes UP/DOWN"], [3107, "not-http", "ignored"]]) {
  console.log(`  ${p}  ${n.padEnd(12)} -> ${what}`);
}
console.log("Open Local API Monitor and watch them appear. Ctrl+C to stop.");
process.on("SIGINT", () => process.exit(0));
process.on("SIGTERM", () => process.exit(0));
