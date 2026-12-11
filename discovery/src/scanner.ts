/**
 * Finds which TCP ports on THIS computer accept connections.
 * It only ever connects to the loopback addresses in LOOPBACK_HOSTS; the function takes no host
 * argument on purpose, so it cannot be pointed at another machine.
 */
import net from "node:net";
import { LOOPBACK_HOSTS, type LoopbackHost } from "./config.js";

function tryConnect(host: LoopbackHost, port: number, timeoutMs: number): Promise<boolean> {
  return new Promise(resolve => {
    const socket = new net.Socket();
    let settled = false;
    const finish = (open: boolean) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve(open);
    };
    socket.setTimeout(timeoutMs);
    socket.once("connect", () => finish(true));
    socket.once("timeout", () => finish(false));
    socket.once("error", () => finish(false));
    socket.connect({ host, port });
  });
}

/** Returns port -> the loopback address that answered (IPv4 preferred, IPv6 as a fallback). */
export async function scanLoopback(
  ports: readonly number[],
  opts: { timeoutMs: number; concurrency: number },
): Promise<Map<number, LoopbackHost>> {
  const open = new Map<number, LoopbackHost>();
  let next = 0;
  async function worker() {
    while (next < ports.length) {
      const port = ports[next++];
      for (const host of LOOPBACK_HOSTS) {
        if (await tryConnect(host, port, opts.timeoutMs)) { open.set(port, host); break; }
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(opts.concurrency, ports.length) }, worker));
  return open;
}
