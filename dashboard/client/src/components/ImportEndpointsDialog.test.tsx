// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ImportEndpointsDialog } from "./ImportEndpointsDialog";

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

let posted: unknown[];
let reply: (body: Record<string, unknown>) => Response;
beforeEach(() => {
  posted = [];
  reply = () => json(201, {});
  vi.stubGlobal("fetch", vi.fn(async (_url: string, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body));
    posted.push(body);
    return reply(body);
  }));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const flush = () => act(async () => { await new Promise(r => setTimeout(r, 0)); });
const box = () => screen.getByLabelText("Endpoint records from the file") as HTMLTextAreaElement;
const counter = () => screen.getByTitle("Invalid records / total records").textContent;
const addBtn = () => screen.getByRole("button", { name: /^Add endpoints?$/ }) as HTMLButtonElement;

// Records 1 and 3 are fine, 2 and 4 have no URL.
const TEXT = "[\nhttps://a.example.com\n]\n[\n30 seconds\n]\n[\nhttps://c.example.com\n]\n[\nx@gmail.com\n]";

function open(text = TEXT, extra: Partial<Parameters<typeof ImportEndpointsDialog>[0]> = {}) {
  const props = { fileName: "list.txt", kind: "txt" as const, initialText: text, existingUrls: [], onClose: vi.fn(), onImported: vi.fn(), ...extra };
  render(<ImportEndpointsDialog {...props} />);
  return props;
}

describe("ImportEndpointsDialog", () => {
  it("shows invalid/total and opens with the cursor on the first INVALID record, not record 1", () => {
    open();
    expect(counter()).toBe("2/4");
    expect(box().selectionStart).toBe(TEXT.indexOf("30 seconds"));
    expect(screen.getByText(/Record 2, line 5:/)).toBeTruthy();
    expect(addBtn().disabled).toBe(true);
    expect(addBtn().className).not.toMatch(/ready/);
  });

  it("Next invalid jumps to the next invalid record and wraps around", () => {
    open();
    fireEvent.click(screen.getByRole("button", { name: /Next invalid/ }));
    expect(box().selectionStart).toBe(TEXT.indexOf("x@gmail.com"));
    expect(screen.getByText(/Record 4, line 11:/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /Next invalid/ }));
    expect(box().selectionStart).toBe(TEXT.indexOf("30 seconds"));
  });

  it("the count drops as records are fixed, and Add turns green at 0", () => {
    open();
    const fixedOne = TEXT.replace("[\n30 seconds", "[\nhttps://b.example.com\n30 seconds");
    fireEvent.change(box(), { target: { value: fixedOne } });
    expect(counter()).toBe("1/4");
    fireEvent.change(box(), { target: { value: fixedOne.replace("[\nx@gmail.com", "[\nhttps://d.example.com\nx@gmail.com") } });
    expect(counter()).toBe("0/4");
    expect(addBtn().disabled).toBe(false);
    expect(addBtn().className).toMatch(/ready/);
  });

  it("adds every record with the defaults filled in, then closes", async () => {
    const p = open("[\nhttps://a.example.com\n30 seconds\n]");
    fireEvent.click(addBtn());
    await flush();
    expect(posted).toEqual([{ url: "https://a.example.com", http_method: "GET", check_interval: 30, alert_email: null, alert_threshold: 3 }]);
    expect(p.onImported).toHaveBeenCalledWith(1);
    expect(p.onClose).toHaveBeenCalled();
  });

  it("keeps the records the backend refused, with the reason, and stays open", async () => {
    reply = b => (b.url === "https://b.example.com" ? json(409, { error: true }) : json(201, {}));
    const p = open("[https://a.example.com]\n[https://b.example.com]");
    fireEvent.click(addBtn());
    await flush(); await flush();
    expect(p.onImported).toHaveBeenCalledWith(1);
    expect(p.onClose).not.toHaveBeenCalled();
    expect(box().value).toBe("[https://b.example.com]");
    expect(counter()).toBe("1/1");
    expect(screen.getByText(/already being monitored/)).toBeTruthy();
  });
});
