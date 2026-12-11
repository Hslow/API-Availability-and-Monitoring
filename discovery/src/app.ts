import fs from "node:fs";
import path from "node:path";
import express from "express";
import type { Monitor } from "./monitor.js";
import { hostGuard, originGuard } from "./security.js";

export function createApp(monitor: Monitor, opts: { port: number; clientDir?: string }) {
  const app = express();
  app.disable("x-powered-by");
  app.use(hostGuard(opts.port));
  app.use((_req, res, next) => {
    res.set({ "X-Content-Type-Options": "nosniff", "Referrer-Policy": "no-referrer" });
    next();
  });

  app.get("/health", (_req, res) => { res.json({ status: "ok" }); });

  app.use("/api", (_req, res, next) => { res.set("Cache-Control", "no-store"); next(); });
  app.get("/api/status", (_req, res) => { res.json(monitor.getStatus()); });
  app.post("/api/scan", originGuard, (_req, res) => {
    const r = monitor.triggerScan();
    res.status(r.started ? 202 : 429).json(r);
  });
  app.use("/api", (_req, res) => { res.status(404).json({ error: true, message: "Not found" }); });

  // The built dashboard (after `npm run build`), served from the same port.
  const index = opts.clientDir ? path.join(opts.clientDir, "index.html") : null;
  if (opts.clientDir && index && fs.existsSync(index)) {
    app.use(express.static(opts.clientDir));
    app.use((req, res, next) => {
      if (req.method !== "GET") return next();
      res.sendFile(index);
    });
  }

  // Combined edition: no page of its own here - the dashboard lives on the backend's address.
  if (!(opts.clientDir && index && fs.existsSync(index))) {
    app.get("/", (_req, res) => {
      res.type("text/plain").send("Local-discovery service (data only). Open the dashboard on the backend's address, tab \"Discovered\".\n");
    });
  }

  app.use((err: Error, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    console.error(err);
    res.status(500).json({ error: true, message: "Internal error" });
  });
  return app;
}
