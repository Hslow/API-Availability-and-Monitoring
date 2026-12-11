import express from "express";
import { reportsRouter } from "./routes/reports.js";

export function createApp() {
  const app = express();
  // No CORS on purpose: the browser only ever reaches this service through a same-origin proxy
  // (Vite in development, the backend in production), so other websites get no access to it.
  // Checks for 30 days x many endpoints can be large, so allow a bigger JSON body.
  app.use(express.json({ limit: "25mb" }));

  app.get("/health", (_req, res) => { res.json({ status: "ok" }); });
  app.use("/reports", reportsRouter);

  // Express 5 forwards async errors here automatically.
  app.use((err: Error, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    console.error(err);
    res.status(500).json({ error: "Report generation failed." });
  });
  return app;
}
