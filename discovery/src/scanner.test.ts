import net from "node:net";
import { afterAll, describe, expect, it } from "vitest";
import { scanLoopback } from "./scanner.js";
import { freePort, listenHttp, listenRawTcp, type Started } from "./testHelpers.js";

const opts = { timeoutMs: 300, concurrency: 20 };
const cleanup: Started[] = [];
afterAll(async () => { for (const s of cleanup) await s.close(); });

const canBindIpv6 = await new Promise<boolean>(resolve => {
  const s = net.createServer();
  s.once("error", () => resolve(false));
  s.listen(0, "::1", () => s.close(() => resolve(true)));
});

describe("scanLoopback", () => {
  it("finds listening ports and ignores closed ones", async () => {
    const a = await listenHttp(() => {}); const b = await listenRawTcp(); cleanup.push(a, b);
    const closed = await freePort();
    const open = await scanLoopback([a.port, b.port, closed], opts);
    expect([...open.keys()].sort()).toEqual([a.port, b.port].sort());
    expect(open.get(a.port)).toBe("127.0.0.1");
  });
  it("returns nothing when nothing is listening", async () => {
    expect((await scanLoopback([await freePort(), await freePort()], opts)).size).toBe(0);
  });
  it("copes with an empty list", async () => {
    expect((await scanLoopback([], opts)).size).toBe(0);
  });
  it("scans a few thousand ports quickly", async () => {
    const start = Date.now();
    await scanLoopback(Array.from({ length: 3000 }, (_, i) => 20_000 + i), { timeoutMs: 300, concurrency: 300 });
    expect(Date.now() - start).toBeLessThan(15_000);
  });
  it.skipIf(!canBindIpv6)("also finds a service that listens on IPv6 only (e.g. dev servers bound to ::1)", async () => {
    const v6 = await listenHttp(() => {}, 0, "::1"); cleanup.push(v6);
    const open = await scanLoopback([v6.port], opts);
    expect(open.get(v6.port)).toBe("::1");
  });
});
