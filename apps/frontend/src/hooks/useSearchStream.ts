import { useState, useCallback, useRef } from "react";
import type { Car, SearchFilters, SiteStatus } from "@cars-webscrapper/shared";
import { EMPTY_FEED, MAX_FEED_EVENTS, appendCapped, type Feed } from "../lib/activityFeed.js";
import { getSearch, streamSearch } from "../lib/api.js";
import { CONNECTION_LOST_REASON, followSearch, type Ending } from "../lib/followSearch.js";
import { cancelSites, failUnfinishedSites } from "../lib/searchStatus.js";

type Status = "idle" | "running" | "done" | "failed" | "cancelled";

const HANDLER_FAILURE = "No se pudo mostrar un evento de la búsqueda";

export function useSearchStream() {
  const [status, setStatus] = useState<Status>("idle");
  // Filters of the latest search, to refill the form when the user comes back to it
  const [filters, setFilters] = useState<SearchFilters | null>(null);
  // Controller of the latest search: cancel() aborts it
  const controllerRef = useRef<AbortController | null>(null);
  const [feed, setFeed] = useState<Feed>(EMPTY_FEED);
  const [cars, setCars] = useState<Car[]>([]);
  const [summary, setSummary] = useState<{ carsFound: number; durationMs: number } | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  // Last status of each site, in the order the sites first reported
  const [sites, setSites] = useState<SiteStatus[]>([]);

  const run = useCallback(async (filters: SearchFilters) => {
    const controller = new AbortController();
    controllerRef.current = controller;
    setStatus("running");
    setFilters(filters);
    setFeed(EMPTY_FEED);
    setCars([]);
    setSummary(null);
    setFailure(null);
    setSites([]);

    let ending: Ending | null;
    try {
      ending = await followSearch({
        stream: (onEvent) => streamSearch(filters, onEvent, controller.signal),
        load: getSearch,
        signal: controller.signal,
        onConnectionLost: () => setSites((prev) => failUnfinishedSites(prev, CONNECTION_LOST_REASON)),
        onCancel: () => {
          setSites((prev) => cancelSites(prev));
          setStatus("cancelled");
        },
        onEvent: (event) => {
          setFeed((prev) => appendCapped(prev, event, MAX_FEED_EVENTS));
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
        },
      });
    } catch (err) {
      // An error while handling an event: show the search as failed instead of running forever
      console.error(err);
      controller.abort(); // closes the stream, which is no longer read
      if (controllerRef.current !== controller) return;
      // Sites still running would keep spinning: close them as failed, as a lost connection does
      setSites((prev) => failUnfinishedSites(prev, HANDLER_FAILURE));
      setFailure(HANDLER_FAILURE);
      setStatus("failed");
      return;
    }

    // Another search may have started while the stored one was being read
    if (!ending || controllerRef.current !== controller) return;
    const { saved, view } = ending;
    if (saved) {
      setCars(saved.cars);
      // Empty when the backend could not store them: the live ones are better than nothing
      if (saved.sites.length > 0) setSites(saved.sites);
    }
    setSummary(view.summary);
    setFailure(view.failure);
    setStatus(view.status);
  }, []);

  const cancel = useCallback(() => {
    controllerRef.current?.abort();
  }, []);

  return { status, filters, feed, cars, summary, failure, sites, run, cancel };
}
