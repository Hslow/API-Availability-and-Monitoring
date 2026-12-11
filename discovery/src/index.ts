import path from "node:path";
import { fileURLToPath } from "node:url";
import { createApp } from "./app.js";
import { loadConfig } from "./config.js";
import { Monitor } from "./monitor.js";

let cfg;
try { cfg = loadConfig(); } catch (e) { console.error(`Configuration error: ${(e as Error).message}`); process.exit(1); }

const here = path.dirname(fileURLToPath(import.meta.url));
const monitor = new Monitor(cfg, cfg.port);
const app = createApp(monitor, { port: cfg.port, clientDir: path.resolve(here, "../../client/dist") });

// 127.0.0.1 only: this page lists what runs on your computer, so it must not be reachable from the network.
const server = app.listen(cfg.port, "127.0.0.1", () => {
  console.log(`Local API Monitor  ->  http://localhost:${cfg.port}`);
  console.log(`Looking at ${cfg.scanPorts.length} local ports every ${cfg.intervalMs / 1000}s (loopback only). Ctrl+C to stop.`);
  monitor.start();
});
server.on("error", (e: NodeJS.ErrnoException) => {
  console.error(e.code === "EADDRINUSE" ? `Port ${cfg.port} is already in use. Set PORT=<another number> and try again.` : e.message);
  process.exit(1);
});
const shutdown = () => { monitor.stop(); server.close(() => process.exit(0)); setTimeout(() => process.exit(0), 1500).unref(); };
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
