import { useCallback, useEffect, useState } from "react";
import type { SearchDetail, Car } from "@cars-webscrapper/shared";
import { getSearch } from "../lib/api.js";
import { isMissingSearch } from "../lib/loadError.js";
import { mergeCars } from "../lib/mergeCars.js";
import { startPolling } from "../lib/polling.js";

type SearchDetailState =
  | { status: "loading" }
  | { status: "loaded"; data: SearchDetail & { cars: Car[] } }
  | { status: "missing" }
  | { status: "error" };

// A null id is not a valid search id: nothing is requested and the search counts as missing
export function useSearchDetail(id: number | null): { state: SearchDetailState; retry: () => void } {
  const [state, setState] = useState<SearchDetailState>(
    id === null ? { status: "missing" } : { status: "loading" },
  );
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (id === null) {
      setState({ status: "missing" });
      return;
    }
    // The id may change before the answer arrives: a late one must not replace the current search
    let stale = false;
    let stopPolling: (() => void) | undefined;
    // True while the search is running, so it has to be read again
    const load = async (searchId: number) => {
      const data = await getSearch(searchId);
      if (stale) return false;
      // Cars already on screen keep their objects, so their rows are not repainted
      setState((prev) => ({
        status: "loaded",
        data: {
          ...data,
          cars: mergeCars(prev.status === "loaded" ? prev.data.cars : [], data.cars),
        },
      }));
      return data.status === "running";
    };
    setState({ status: "loading" });
    load(id)
      .then((running) => {
        if (running && !stale) stopPolling = startPolling(() => load(id));
      })
      .catch((error: unknown) => {
        if (!stale) setState({ status: isMissingSearch(error) ? "missing" : "error" });
      });
    return () => {
      stale = true;
      stopPolling?.();
    };
  }, [id, attempt]);

  const retry = useCallback(() => setAttempt((n) => n + 1), []);

  return { state, retry };
}
