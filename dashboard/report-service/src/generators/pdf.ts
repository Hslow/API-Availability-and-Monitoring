/** PDF export (FR7) using pdfkit 0.20.2. Returns the finished file as a Buffer. */
import PDFDocument from "pdfkit";
import type { ReportPayload } from "../types.js";
import { formatDeviceTime } from "../time.js";

const BLUE = "#1F4E79", GREY = "#6B7480", RED = "#B3392F", GREEN = "#2E7D6B";

/** A short description of the selected endpoints: the summary table below lists every one. */
function endpointSummary(names: string[]): string {
  if (names.length <= 3) return names.join(", ");
  return `${names.length} endpoints (${names.slice(0, 2).join(", ")} and ${names.length - 2} more \u2014 see table)`;
}

export function buildPdf(p: ReportPayload): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: "A4", margin: 50, info: { Title: "API Health Report" } });
    const chunks: Buffer[] = [];
    doc.on("data", (c: Buffer) => chunks.push(c));
    doc.on("end", () => resolve(Buffer.concat(chunks)));
    doc.on("error", reject);

    const want = new Set(p.scope.metrics);
    const left = doc.page.margins.left;
    const width = doc.page.width - left - doc.page.margins.right;

    // ---- Title block
    doc.fillColor(BLUE).fontSize(20).text("API Health Report");
    doc.moveDown(0.3).fillColor(GREY).fontSize(10)
      .text(`Period: ${p.scope.from} to ${p.scope.to}`)
      .text(`Endpoints: ${endpointSummary(p.endpoints.map(e => e.name))}`)
      .text(`Generated: ${formatDeviceTime(p.generatedAt, p.timeZone)}`)
      .text(`SLA thresholds: avg response <= ${p.thresholds.maxResponseTimeMs} ms, uptime >= ${p.thresholds.minUptimePercent}%`);
    doc.moveDown();

    // ---- Summary table
    if (want.has("uptime") || want.has("avgResponse")) {
      doc.fillColor(BLUE).fontSize(14).text("Summary");
      doc.moveDown(0.4);
      const cols = [
        { h: "Endpoint", w: 0.34, v: (r: ReportPayload["summary"][number]) => r.endpointName, on: true },
        { h: "Uptime", w: 0.14, v: (r: ReportPayload["summary"][number]) => `${r.uptimePercent}%`, on: want.has("uptime") },
        { h: "Avg ms", w: 0.14, v: (r: ReportPayload["summary"][number]) => String(r.avgResponseMs), on: want.has("avgResponse") },
        { h: "Max ms", w: 0.14, v: (r: ReportPayload["summary"][number]) => String(r.maxResponseMs), on: want.has("avgResponse") },
        { h: "Checks", w: 0.12, v: (r: ReportPayload["summary"][number]) => String(r.totalChecks), on: true },
        { h: "Failed", w: 0.12, v: (r: ReportPayload["summary"][number]) => String(r.failedChecks), on: true },
      ].filter(c => c.on);
      const totalW = cols.reduce((sum, c) => sum + c.w, 0);
      const colWidth = (c: { w: number }) => (c.w / totalW) * width;
      const PAD = 2, ROW_GAP = 6, FONT_SIZE = 9.5;
      const bottom = () => doc.page.height - doc.page.margins.bottom - 20;

      // Height of a row = height of its tallest (possibly wrapped) cell.
      const rowHeight = (cells: string[], bold: boolean) => {
        doc.font(bold ? "Helvetica-Bold" : "Helvetica").fontSize(FONT_SIZE);
        return Math.max(...cols.map((c, i) => doc.heightOfString(cells[i], { width: colWidth(c) - PAD * 2 })));
      };
      const drawRow = (cells: string[], bold: boolean, y: number) => {
        let x = left;
        cols.forEach((c, i) => {
          doc.font(bold ? "Helvetica-Bold" : "Helvetica").fillColor(bold ? BLUE : "#222").fontSize(FONT_SIZE)
            .text(cells[i], x + PAD, y, { width: colWidth(c) - PAD * 2 });
          x += colWidth(c);
        });
      };
      const drawHeader = (y: number) => {
        const cells = cols.map(c => c.h);
        drawRow(cells, true, y);
        const h = rowHeight(cells, true);
        doc.moveTo(left, y + h + 3).lineTo(left + width, y + h + 3).strokeColor("#CCCCCC").stroke();
        return y + h + ROW_GAP + 3;
      };

      let y = drawHeader(doc.y);
      for (const r of p.summary) {
        const cells = cols.map(c => c.v(r));
        const h = rowHeight(cells, false);
        if (y + h > bottom()) {                      // new page: repeat the column headings
          doc.addPage();
          y = drawHeader(doc.page.margins.top);
        }
        drawRow(cells, false, y);
        y += h + ROW_GAP;
      }
      doc.y = y + 6; doc.x = left; doc.font("Helvetica");
      doc.moveDown();
    }

    // ---- SLA breaches
    if (want.has("slaBreaches")) {
      if (doc.y > doc.page.height - 140) doc.addPage();
      doc.fillColor(BLUE).fontSize(14).text("SLA breaches", left);
      doc.moveDown(0.4).fontSize(10);
      if (p.breaches.length === 0) {
        doc.fillColor(GREEN).text("No SLA breaches in this period. All selected endpoints met the configured thresholds.");
      } else {
        for (const b of p.breaches) {
          doc.fillColor(RED).text(`! ${b.endpointName}: `, { continued: true })
             .fillColor("#222").text(b.message);
        }
      }
    }

    // ---- Footer
    doc.moveDown(2).fillColor(GREY).fontSize(8)
      .text(`Based on ${p.checks.length} recorded checks. Generated by the Dashboard and Reporting Visualization Module.`, left);
    doc.end();
  });
}
