import { useState, useCallback, useRef } from "react";
import type { Car, SearchFilters, SiteStatus, SseEvent, UsageSummary } from "@cars-webscrapper/shared";
import { streamSearch } from "../lib/api.js";
import { cancelSites } from "../lib/searchStatus.js";

type Status = "idle" | "running" | "done" | "failed" | "cancelled";

export function useSearchStream() {
  const [status, setStatus] = useState<Status>("idle");
  // Controller of the search in progress: cancel() aborts it
  const controllerRef = useRef<AbortController | null>(null);
  const [events, setEvents] = useState<SseEvent[]>([]);
  const [cars, setCars] = useState<Car[]>([]);
  const [summary, setSummary] = useState<{
    carsFound: number;
    durationMs: number;
    usage: UsageSummary | null;
  } | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  // Last status of each site, in the order the sites first reported
  const [sites, setSites] = useState<SiteStatus[]>([]);

  const run = useCallback(async (filters: SearchFilters) => {
    const controller = new AbortController();
    controllerRef.current = controller;
    setStatus("running");
    setEvents([]);
    setCars([]);
    setSummary(null);
    setFailure(null);
    setSites([]);

    try {
      await streamSearch(filters, (event) => {
        setEvents((prev) => [...prev, event]);
        if (event.type === "site_status") {
          const { type: _type, ...status } = event;
          setSites((prev) =>
            prev.some((s) => s.site === status.site)
              ? prev.map((s) => (s.site === status.site ? status : s))
              : [...prev, status]
          );
        }
        if (event.type === "car_saved") {
          setCars((prev) => [...prev, event.car]);
        }
        if (event.type === "done") {
          setSummary({
            carsFound: event.carsFound,
            durationMs: event.durationMs,
            usage: event.usage,
          });
          setStatus("done");
        }
        if (event.type === "extraction_failed") {
          setFailure(event.reason);
          setStatus("failed");
        }
      }, controller.signal);
    } catch (err) {
      // The user cancelled: the reader rejects with an AbortError, which is not a failure
      if (controller.signal.aborted) {
        setSites((prev) => cancelSites(prev));
        setStatus("cancelled");
        return;
      }
      setFailure(err instanceof Error ? err.message : "Unknown error");
      setStatus("failed");
    } finally {
      controllerRef.current = null;
    }
  }, []);

  const cancel = useCallback(() => {
    controllerRef.current?.abort();
  }, []);

  return { status, events, cars, summary, failure, sites, run, cancel };
}
