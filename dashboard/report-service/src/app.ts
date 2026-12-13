import express from "express";
import { reportsRouter } from "./routes/reports.js";

export function createApp() {
  const app = express();
  // request body limit
  app.use(express.json({ limit: "25mb" }));

  app.get("/health", (_req, res) => { res.json({ status: "ok" }); });
  app.use("/reports", reportsRouter);

  // error handler
  app.use((err: Error, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    console.error(err);
    res.status(500).json({ error: "Report generation failed." });
  });
  return app;
}
