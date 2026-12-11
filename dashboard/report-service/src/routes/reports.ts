/** POST /reports/pdf and POST /reports/csv. Never calls the backend: it only formats what it is given. */
import { Router } from "express";
import { buildCsv } from "../generators/csv.js";
import { buildPdf } from "../generators/pdf.js";
import { validatePayload } from "../validate.js";

export const reportsRouter = Router();

reportsRouter.post("/pdf", async (req, res) => {
  const v = validatePayload(req.body);
  if (!v.ok) { res.status(400).json({ error: v.error }); return; }
  const pdf = await buildPdf(v.payload);
  res.type("application/pdf")
     .set("Content-Disposition", `attachment; filename="api-health-report.pdf"`)
     .send(pdf);
});

reportsRouter.post("/csv", (req, res) => {
  const v = validatePayload(req.body);
  if (!v.ok) { res.status(400).json({ error: v.error }); return; }
  res.type("text/csv")
     .set("Content-Disposition", `attachment; filename="api-health-report.csv"`)
     .send(buildCsv(v.payload));
});
