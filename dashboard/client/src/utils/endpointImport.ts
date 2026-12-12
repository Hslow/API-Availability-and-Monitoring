/**
 * Bulk import: turns the text of a .csv or .txt file into endpoint records that can be checked,
 * corrected in place, and then added one by one.
 *
 * CSV: one endpoint per row. Columns are url, alert email, then any of method / check interval /
 *   alert after. A header row (e.g. "url,alert email,method,interval,alert after") is optional;
 *   with one, columns may be in any order. An empty cell means "use the default".
 *
 * TXT: each endpoint sits between "[" and "]", one detail per line, any order, e.g.
 *     [
 *     https://api.example.com/health
 *     30 seconds
 *     ]
 *   A line can also be written as "key: value" (url, email, method, interval, alert after).
 *
 * Anything left out gets the default: GET, every 60 seconds, the default alert email, alert
 * after 3 failed checks. The only thing every record must have is its URL.
 */
import {
  DEFAULT_ALERT_THRESHOLD, MAX_ALERT_THRESHOLD, METHODS, validateInput,
  type EndpointInput, type HttpMethod,
} from "../api/endpoints";

export const DEFAULT_IMPORT_INTERVAL_S = 60;
export const MAX_IMPORT_BYTES = 1024 * 1024;

export type ImportKind = "csv" | "txt";

export interface ImportRecord {
  /** 0-based position in the file. */
  index: number;
  /** Offsets of the whole record in the text (CSV: the row; TXT: "[" .. "]"). */
  start: number;
  end: number;
  /** Where the cursor goes to fix this record (its first problem, or its start). */
  focus: number;
  /** 1-based line of `focus`. */
  line: number;
  /** The record's own text, exactly as it is in the file. */
  raw: string;
  input: EndpointInput;
  errors: string[];
}

export interface ParseResult {
  kind: ImportKind;
  records: ImportRecord[];
  /** CSV header row text, kept so failed rows can be written back under it. */
  header: string | null;
}

type Field = "url" | "email" | "method" | "interval" | "threshold";

interface Draft {
  url?: string; email?: string; method?: string; interval?: string; threshold?: string;
  problems: { msg: string; at: number }[];
}

/* ------------------------------------------------------------------ value parsing */

const UNIT_SECONDS: Record<string, number> = {
  s: 1, sec: 1, secs: 1, second: 1, seconds: 1,
  m: 60, min: 60, mins: 60, minute: 60, minutes: 60,
  h: 3600, hr: 3600, hrs: 3600, hour: 3600, hours: 3600,
};
const INTERVAL_RE = /^(?:every\s+)?(\d+(?:\.\d+)?)\s*(s|secs?|seconds?|m|mins?|minutes?|h|hrs?|hours?)$/i;
const THRESHOLD_RE = /^(?:(?:alert\s+)?after\s+|threshold\s+)?(\d+)\s*(?:fail(?:ures?|ed(?:\s+checks?)?|s)?|times|checks?|in a row)?$/i;
const KEY_RE = /^\s*(url|endpoint|name|link|e-?mail|alert[\s_-]*e-?mail|method|http[\s_-]*method|interval|check[\s_-]*interval|every|frequency|threshold|alert[\s_-]*after|alert[\s_-]*threshold)\s*[:=]\s*(.*)$/i;

function isMethod(v: string): boolean {
  return (METHODS as readonly string[]).includes(v.trim().toUpperCase());
}

/** "30 seconds", "30s", "5min", "every 2 hours", "45" (seconds) -> seconds, or NaN. */
export function parseInterval(v: string): number {
  const t = v.trim();
  if (/^\d+(\.\d+)?$/.test(t)) return Number(t);
  const m = INTERVAL_RE.exec(t);
  return m ? Math.round(Number(m[1]) * UNIT_SECONDS[m[2].toLowerCase()]) : NaN;
}

function looksLikeInterval(v: string): boolean { return INTERVAL_RE.test(v.trim()); }
function looksLikeThreshold(v: string): boolean {
  const t = v.trim();
  return THRESHOLD_RE.test(t) && !/^\d+$/.test(t);   // a bare number alone is read as an interval
}
function parseThreshold(v: string): number {
  const m = THRESHOLD_RE.exec(v.trim());
  return m ? Number(m[1]) : NaN;
}

/** Adds a scheme to "api.example.com/health" so a bare host still works. */
export function normalizeUrl(v: string): string {
  const t = v.trim();
  if (!t || /^[a-z][a-z0-9+.-]*:\/\//i.test(t)) return t;
  if (/^(localhost|\d{1,3}(\.\d{1,3}){3})(:\d+)?(\/|$)/i.test(t)) return `http://${t}`;
  if (/^[a-z0-9-]+(\.[a-z0-9-]+)+(:\d+)?(\/\S*)?$/i.test(t)) return `https://${t}`;
  return t;
}

function keyToField(key: string): Field {
  const k = key.toLowerCase();
  if (/mail/.test(k)) return "email";
  if (/method/.test(k)) return "method";
  if (/threshold|after/.test(k)) return "threshold";
  if (/interval|every|frequency/.test(k)) return "interval";
  return "url";
}

const FIELD_LABEL: Record<Field, string> = {
  url: "URL", email: "alert email", method: "method", interval: "check interval", threshold: "alert after",
};

function setField(d: Draft, f: Field, value: string, at: number) {
  if (d[f] !== undefined) d.problems.push({ msg: `The ${FIELD_LABEL[f]} is given twice.`, at });
  else d[f] = value;
}

/** Works out what a free-standing value is (TXT lines, and CSV cells after the first). */
function guessField(v: string): Field | null {
  const t = v.trim();
  if (t.includes("@") && !t.includes("://")) return "email";
  if (isMethod(t)) return "method";
  if (/^\d+(\.\d+)?$/.test(t) || looksLikeInterval(t)) return "interval";
  if (looksLikeThreshold(t)) return "threshold";
  return null;
}

/** Turns a draft into the final record, checking it with the same rules as the Add form. */
function finish(d: Draft, base: Omit<ImportRecord, "input" | "errors" | "focus" | "line">, text: string, contentStart: number): ImportRecord {
  const problems = [...d.problems];
  const url = normalizeUrl(d.url ?? "");
  const method = (d.method?.trim().toUpperCase() || "GET") as HttpMethod;
  if (d.method?.trim() && !isMethod(d.method)) problems.push({ msg: `Method must be one of ${METHODS.join(", ")}.`, at: contentStart });
  const intervalSeconds = d.interval?.trim() ? parseInterval(d.interval) : DEFAULT_IMPORT_INTERVAL_S;
  const alertThreshold = d.threshold?.trim() ? parseThreshold(d.threshold) : DEFAULT_ALERT_THRESHOLD;
  const alertEmail = d.email?.trim() ?? "";

  if (!url) problems.unshift({ msg: "The endpoint URL is missing. Every record needs one.", at: contentStart });
  const errs = validateInput(url, intervalSeconds, alertEmail, alertThreshold);
  if (url && errs.url) problems.push({ msg: errs.url, at: contentStart });
  if (errs.interval) problems.push({ msg: d.interval?.trim() && Number.isNaN(intervalSeconds) ? `"${d.interval.trim()}" is not a check interval. Write it like 30 seconds, 5 minutes or 1 hour.` : `Check interval: ${errs.interval}`, at: contentStart });
  if (errs.email) problems.push({ msg: `Alert email: ${errs.email}`, at: contentStart });
  if (errs.threshold) problems.push({ msg: `Alert after: enter a whole number from 1 to ${MAX_ALERT_THRESHOLD}.`, at: contentStart });

  const focus = problems.length ? Math.min(...problems.map(p => p.at)) : contentStart;
  return {
    ...base, focus, line: lineOf(text, focus),
    input: { url, method, intervalSeconds, alertEmail, alertThreshold },
    errors: problems.map(p => p.msg),
  };
}

export function lineOf(text: string, pos: number): number {
  let n = 1;
  for (let i = 0; i < pos && i < text.length; i++) if (text.charCodeAt(i) === 10) n++;
  return n;
}

/* ------------------------------------------------------------------------- CSV */

interface CsvRow { cells: { value: string; at: number }[]; start: number; end: number }

function detectDelimiter(text: string): string {
  const first = text.split(/\r?\n/).find(l => l.trim()) ?? "";
  const counts = [",", ";", "\t"].map(d => [d, first.split(d).length - 1] as const);
  counts.sort((a, b) => b[1] - a[1]);
  return counts[0][1] > 0 ? counts[0][0] : ",";
}

function splitCsv(text: string, delim: string): CsvRow[] {
  const rows: CsvRow[] = [];
  let cells: CsvRow["cells"] = [];
  let cell = "", cellAt = 0, rowStart = 0, quoted = false;
  const endRow = (end: number) => {
    cells.push({ value: cell, at: cellAt });
    rows.push({ cells, start: rowStart, end });
    cells = []; cell = "";
  };
  for (let i = 0; i <= text.length; i++) {
    const c = text[i];
    if (i === text.length) { if (cell || cells.length || rowStart < text.length) endRow(i); break; }
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') { cell += '"'; i++; }
      else if (c === '"') quoted = false;
      else cell += c;
      continue;
    }
    if (c === '"' && cell.trim() === "") { quoted = true; cell = ""; continue; }
    if (c === delim) { cells.push({ value: cell, at: cellAt }); cell = ""; cellAt = i + 1; continue; }
    if (c === "\n" || c === "\r") {
      endRow(i);
      if (c === "\r" && text[i + 1] === "\n") i++;
      rowStart = i + 1; cellAt = i + 1;
      continue;
    }
    if (cell === "") cellAt = i;
    cell += c;
  }
  return rows;
}

function headerField(cell: string): Field | null {
  const k = cell.trim().toLowerCase();
  if (!k) return null;
  if (/mail/.test(k)) return "email";
  if (/method|verb/.test(k)) return "method";
  if (/threshold|after|fail/.test(k)) return "threshold";
  if (/interval|every|frequen|period/.test(k)) return "interval";
  if (/url|endpoint|name|link|address|host|api/.test(k)) return "url";
  return null;
}

function isHeaderRow(row: CsvRow): boolean {
  const vals = row.cells.map(c => c.value.trim());
  if (vals.some(v => v.includes("://") || v.includes("@"))) return false;
  return vals.some(v => headerField(v) !== null) && headerField(vals[0]) !== null;
}

function parseCsv(text: string): ParseResult {
  const rows = splitCsv(text, detectDelimiter(text)).filter(r => r.cells.some(c => c.value.trim()));
  let header: string | null = null;
  let columns: (Field | null)[] | null = null;
  if (rows.length && isHeaderRow(rows[0])) {
    header = text.slice(rows[0].start, rows[0].end);
    columns = rows[0].cells.map(c => headerField(c.value));
    rows.shift();
  }
  const records = rows.map((row, index) => {
    const d: Draft = { problems: [] };
    row.cells.forEach((cell, col) => {
      const v = cell.value.trim();
      if (!v) return;                                   // empty cell -> default
      if (columns) {
        const f = columns[col];
        if (f) setField(d, f, v, cell.at);
        else d.problems.push({ msg: `Column ${col + 1} has no known heading, so "${v}" can't be used.`, at: cell.at });
        return;
      }
      if (col === 0) { setField(d, "url", v, cell.at); return; }
      let f = guessField(v);
      if (f === "interval" && /^\d+(\.\d+)?$/.test(v) && d.interval !== undefined) f = "threshold";   // number after the interval = alert after
      if (!f && col === 1) f = "email";                // column 2 is the alert email
      if (f) setField(d, f, v, cell.at);
      else d.problems.push({ msg: `"${v}" in column ${col + 1} isn't a method, interval or alert-after value.`, at: cell.at });
    });
    if (d.url === undefined && row.cells[0]) d.url = "";
    const raw = text.slice(row.start, row.end);
    return finish(d, { index, start: row.start, end: row.end, raw }, text, row.cells[0]?.at ?? row.start);
  });
  return { kind: "csv", records, header };
}

/* ------------------------------------------------------------------------- TXT */

function parseTxt(text: string): ParseResult {
  const records: ImportRecord[] = [];
  let open: { start: number; contentStart: number; draft: Draft } | null = null;

  const close = (end: number, missingBracket: boolean) => {
    if (!open) return;
    if (missingBracket) open.draft.problems.push({ msg: 'This record has no closing "]".', at: open.contentStart });
    const raw = text.slice(open.start, end);
    records.push(finish(open.draft, { index: records.length, start: open.start, end, raw }, text, open.contentStart));
    open = null;
  };

  const takeValue = (value: string, at: number) => {
    if (!open) return;                                   // text outside [ ] is ignored (notes, titles)
    const v = value.trim();
    if (!v) return;
    const lead = value.length - value.trimStart().length;
    const pos = at + lead;
    const kv = KEY_RE.exec(v);
    if (kv) { setField(open.draft, keyToField(kv[1]), kv[2], pos); return; }
    let f = guessField(v);
    if (f === "interval" && /^\d+(\.\d+)?$/.test(v) && open.draft.interval !== undefined) f = "threshold";
    if (!f) f = open.draft.url === undefined ? "url" : null;
    if (f) setField(open.draft, f, v, pos);
    else open.draft.problems.push({ msg: `"${v}" isn't a detail this record can use (it already has a URL).`, at: pos });
  };

  let lineStart = 0;
  while (lineStart <= text.length) {
    let lineEnd = text.indexOf("\n", lineStart);
    if (lineEnd === -1) lineEnd = text.length;
    const line = text.slice(lineStart, lineEnd).replace(/\r$/, "");
    let segStart = 0;
    for (let i = 0; i < line.length; i++) {
      const c = line[i];
      if (c === "[") {
        takeValue(line.slice(segStart, i), lineStart + segStart);
        if (open) close(lineStart + i, true);
        // When "[" is alone on its line, the record's content (and the cursor) starts on the next line.
        const restBlank = line.slice(i + 1).trim() === "" && lineEnd < text.length;
        open = { start: lineStart + i, contentStart: restBlank ? lineEnd + 1 : lineStart + i + 1, draft: { problems: [] } };
        segStart = i + 1;
      } else if (c === "]" && open) {
        takeValue(line.slice(segStart, i), lineStart + segStart);
        close(lineStart + i + 1, false);
        segStart = i + 1;
      }
    }
    takeValue(line.slice(segStart), lineStart + segStart);
    if (lineEnd === text.length) break;
    lineStart = lineEnd + 1;
  }
  if (open) close(text.length, true);
  return { kind: "txt", records, header: null };
}

/* ----------------------------------------------------------------------- public */

export function kindFromFile(name: string, text: string): ImportKind {
  if (/\.csv$/i.test(name)) return "csv";
  if (/\.txt$/i.test(name)) return "txt";
  return text.includes("[") ? "txt" : "csv";
}

const canonical = (url: string) => { try { return new URL(url).href; } catch { return url.trim(); } };

/**
 * Parses and checks every record. `existingUrls` are already monitored; `serverErrors` are
 * reasons the backend refused a record last time, keyed by the record's text (they clear as
 * soon as that record is edited).
 */
export function parseImport(text: string, kind: ImportKind, existingUrls: string[] = [], serverErrors: ReadonlyMap<string, string> = new Map()): ParseResult {
  const result = kind === "csv" ? parseCsv(text) : parseTxt(text);
  const existing = new Set(existingUrls.map(canonical));
  const seen = new Map<string, number>();
  for (const r of result.records) {
    if (!r.input.url || r.errors.length) continue;
    const key = canonical(r.input.url);
    if (existing.has(key)) r.errors.push("This URL is already being monitored. Remove this record.");
    else if (seen.has(key)) r.errors.push(`Same URL as record ${seen.get(key)! + 1}. Remove one of them.`);
    else seen.set(key, r.index);
  }
  for (const r of result.records) {
    const server = serverErrors.get(r.raw);
    if (server && !r.errors.length) r.errors.push(server);
  }
  return result;
}

/** The file text with only the given records left (used to keep the ones that failed). */
export function keepRecords(parsed: ParseResult, keep: ImportRecord[], text: string): string {
  const parts = keep.map(r => text.slice(r.start, r.end));
  if (parsed.kind === "csv") return [parsed.header, ...parts].filter((p): p is string => p !== null).join("\n");
  return parts.join("\n\n");
}
