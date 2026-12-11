import { useCallback, useEffect, useRef, useState } from "react";
import { fetchDiscovery, requestScan } from "./api";
import { nextPollDelay } from "./pollDelay";
import type { StatusView } from "./types";

export interface DiscoveryState {
  /** "unknown" until the first answer; "off" = backend has no DISCOVERY_URL, so hide the tab. */
  availability: "unknown" | "on" | "off";
  status: StatusView | null;
  receivedAt: number;
  error: string | null;
  scanNow: () => Promise<string | null>;
}

export function useDiscovery(): DiscoveryState {
  const [availability, setAvailability] = useState<DiscoveryState["availability"]>("unknown");
  const [status, setStatus] = useState<StatusView | null>(null);
  const [receivedAt, setReceivedAt] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const trigger = useRef<() => void>(() => {});

  useEffect(() => {
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const ctl = new AbortController();
    const tick = async () => {
      clearTimeout(timer);
      let delay = 5000;
      try {
        const s = await fetchDiscovery(ctl.signal);
        if (cancelled) return;
        if (s === null) { setAvailability("off"); return; }        // not enabled: stop polling
        setAvailability("on"); setStatus(s); setReceivedAt(Date.now()); setError(null);
        delay = nextPollDelay(s);
      } catch (e) {
        if (cancelled || (e instanceof DOMException && e.name === "AbortError")) return;
        setAvailability(a => (a === "unknown" ? "on" : a));
        setError(e instanceof Error ? e.message : "Unknown error");
      }
      if (cancelled) return;
      timer = setTimeout(tick, delay);
    };
    trigger.current = () => { void tick(); };
    void tick();
    return () => { cancelled = true; clearTimeout(timer); ctl.abort(); };
  }, []);

  const scanNow = useCallback(async () => {
    try {
      const r = await requestScan();
      if (!r.started) return r.reason ?? "A scan could not be started right now.";
      setTimeout(() => trigger.current(), 800);
      return null;
    } catch (e) {
      return e instanceof Error ? e.message : "Could not reach the discovery service.";
    }
  }, []);

  return { availability, status, receivedAt, error, scanNow };
}
