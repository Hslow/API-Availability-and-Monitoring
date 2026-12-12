import { describe, expect, it } from "vitest";
import { keepRecords, kindFromFile, parseImport, parseInterval } from "./endpointImport";

const csv = (t: string, existing: string[] = []) => parseImport(t, "csv", existing);
const txt = (t: string, existing: string[] = []) => parseImport(t, "txt", existing);

describe("CSV import", () => {
  it("first column URL, second alert email, empty cells fall back to the defaults (GET, 60 s, default email, 3)", () => {
    const r = csv("https://a.example.com/health,oncall@gmail.com\nhttps://b.example.com,,,");
    expect(r.records).toHaveLength(2);
    expect(r.records[0].input).toEqual({ url: "https://a.example.com/health", method: "GET", intervalSeconds: 60, alertEmail: "oncall@gmail.com", alertThreshold: 3 });
    expect(r.records[1].input).toMatchObject({ method: "GET", intervalSeconds: 60, alertEmail: "", alertThreshold: 3 });
    expect(r.records.every(x => x.errors.length === 0)).toBe(true);
  });

  it("reads further columns by what they contain: method, interval, then a 2nd number is alert after", () => {
    const [a, b] = csv("https://a.example.com,,POST,30 seconds,5\nhttps://b.example.com,,,120,2").records;
    expect(a.input).toMatchObject({ method: "POST", intervalSeconds: 30, alertThreshold: 5 });
    expect(b.input).toMatchObject({ method: "GET", intervalSeconds: 120, alertThreshold: 2 });
  });

  it("uses a heading row to map columns in any order, and does not count it as a record", () => {
    const r = csv("interval,URL,Alert Email,method\n5 minutes,https://a.example.com,x@gmail.com,put");
    expect(r.header).toBe("interval,URL,Alert Email,method");
    expect(r.records).toHaveLength(1);
    expect(r.records[0].input).toMatchObject({ url: "https://a.example.com/".slice(0, -1), method: "PUT", intervalSeconds: 300, alertEmail: "x@gmail.com" });
  });

  it("a row with details but no URL is invalid; blank rows are not records", () => {
    const r = csv("https://a.example.com\n\n,x@gmail.com,30s\nhttps://c.example.com\n");
    expect(r.records).toHaveLength(3);
    expect(r.records[1].errors[0]).toMatch(/URL is missing/);
    expect(r.records[1].line).toBe(3);
  });

  it("handles quoted cells, semicolon files and a bare host", () => {
    const r = csv('"api.example.com/x";"a@gmail.com";"GET"');
    expect(r.records[0].input).toMatchObject({ url: "https://api.example.com/x", alertEmail: "a@gmail.com" });
    expect(r.records[0].errors).toEqual([]);
  });

  it("flags bad emails, intervals under 30 s, duplicates and URLs already monitored", () => {
    const r = csv("https://a.example.com,not-an-email\nhttps://b.example.com,,,10s\nhttps://c.example.com\nhttps://c.example.com\nhttps://d.example.com", ["https://d.example.com/"]);
    expect(r.records.map(x => x.errors.length > 0)).toEqual([true, true, false, true, true]);
    expect(r.records[1].errors[0]).toMatch(/30 seconds/);
    expect(r.records[3].errors[0]).toMatch(/Same URL as record 3/);
    expect(r.records[4].errors[0]).toMatch(/already being monitored/);
  });
});

describe("TXT import", () => {
  it("each [ ... ] is one record, one detail per line, the rest default", () => {
    const r = txt("[\nhttps://a.example.com\n30seconds\n]\n[\nhttps://b.example.com\nb@gmail.com\nPOST\n5 minutes\nalert after 4\n]");
    expect(r.records).toHaveLength(2);
    expect(r.records[0].input).toEqual({ url: "https://a.example.com", method: "GET", intervalSeconds: 30, alertEmail: "", alertThreshold: 3 });
    expect(r.records[1].input).toEqual({ url: "https://b.example.com", method: "POST", intervalSeconds: 300, alertEmail: "b@gmail.com", alertThreshold: 4 });
  });

  it("accepts key: value lines and brackets on the same line as a detail", () => {
    const r = txt("[url: https://a.example.com\ninterval = 2 hours]\n[https://b.example.com]");
    expect(r.records.map(x => x.input.intervalSeconds)).toEqual([7200, 60]);
    expect(r.records.every(x => x.errors.length === 0)).toBe(true);
  });

  it("a record without a URL is invalid and its cursor position is inside that record", () => {
    const text = "[\nhttps://a.example.com\n]\n[\n30 seconds\nx@gmail.com\n]";
    const r = txt(text);
    expect(r.records[1].errors[0]).toMatch(/URL is missing/);
    expect(r.records[1].focus).toBe(text.indexOf("30 seconds"));
  });

  it("an unclosed [ and an unknown second line are reported", () => {
    const r = txt("[\nhttps://a.example.com\nwhat is this\n]\n[\nhttps://b.example.com");
    expect(r.records[0].errors[0]).toMatch(/what is this/);
    expect(r.records[1].errors[0]).toMatch(/no closing "\]"/);
  });

  it("text outside brackets is ignored", () => {
    expect(txt("My endpoints\n[\nhttps://a.example.com\n]\nthe end").records).toHaveLength(1);
  });
});

describe("helpers", () => {
  it("parseInterval understands units", () => {
    expect([parseInterval("30seconds"), parseInterval("5 min"), parseInterval("every 1 hour"), parseInterval("45"), parseInterval("soon")])
      .toEqual([30, 300, 3600, 45, NaN]);
  });

  it("kindFromFile goes by extension, then content", () => {
    expect([kindFromFile("a.CSV", "["), kindFromFile("a.txt", ""), kindFromFile("list", "[x]"), kindFromFile("list", "a,b")])
      .toEqual(["csv", "txt", "txt", "csv"]);
  });

  it("keepRecords keeps the CSV heading", () => {
    const text = "url,email\nhttps://a.example.com\nhttps://b.example.com";
    const r = csv(text);
    expect(keepRecords(r, [r.records[1]], text)).toBe("url,email\nhttps://b.example.com");
  });
});
