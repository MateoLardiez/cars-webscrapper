import { useState, useCallback, useRef } from "react";
import type { Car, FeedEvent, SearchFilters, SiteStatus } from "@cars-webscrapper/shared";
import { getSearch, streamSearch } from "../lib/api.js";
import { finalViewOf, waitForClosedSearch } from "../lib/reconcileSearch.js";
import { cancelSites } from "../lib/searchStatus.js";

type Status = "idle" | "running" | "done" | "failed" | "cancelled";

export function useSearchStream() {
  const [status, setStatus] = useState<Status>("idle");
  // Controller of the latest search: cancel() aborts it
  const controllerRef = useRef<AbortController | null>(null);
  const [events, setEvents] = useState<FeedEvent[]>([]);
  const [cars, setCars] = useState<Car[]>([]);
  const [summary, setSummary] = useState<{ carsFound: number; durationMs: number } | null>(null);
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
    let searchId: number | null = null;

    // The backend may have finished before noticing the cancel: what it stored wins
    const reconcile = async (id: number) => {
      const saved = await waitForClosedSearch(() => getSearch(id));
      // Another search may have started while waiting
      if (!saved || controllerRef.current !== controller) return;
      const view = finalViewOf(saved);
      setCars(saved.cars);
      // Empty when the backend could not store them: the live ones are better than nothing
      if (saved.sites.length > 0) setSites(saved.sites);
      setSummary(view.summary);
      setFailure(view.failure);
      setStatus(view.status);
    };

    try {
      await streamSearch(filters, (event) => {
        // Only needed to read the search back, it is not activity to show
        if (event.type === "search_started") {
          searchId = event.searchId;
          return;
        }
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
        if (searchId !== null) await reconcile(searchId);
        return;
      }
      setFailure(err instanceof Error ? err.message : "Unknown error");
      setStatus("failed");
    }
  }, []);

  const cancel = useCallback(() => {
    controllerRef.current?.abort();
  }, []);

  return { status, events, cars, summary, failure, sites, run, cancel };
}
