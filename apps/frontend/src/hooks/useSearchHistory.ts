import { useCallback, useEffect, useRef, useState } from "react";
import type { Search } from "@cars-webscrapper/shared";
import { listSearches } from "../lib/api.js";
import { startPolling } from "../lib/polling.js";
import { fetchRunning, mergeRefreshed } from "../lib/refreshHistory.js";

type SearchHistoryState =
  | { status: "loading" }
  | { status: "loaded"; searches: Search[]; nextCursor: number | null; loadingMore: boolean; moreFailed: boolean }
  | { status: "error" };

export function useSearchHistory(): {
  state: SearchHistoryState;
  loadMore: () => void;
  retry: () => void;
} {
  const [state, setState] = useState<SearchHistoryState>({ status: "loading" });
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let stale = false;
    setState({ status: "loading" });
    listSearches()
      .then((page) => {
        if (!stale) setState({ status: "loaded", ...page, loadingMore: false, moreFailed: false });
      })
      .catch(() => {
        if (!stale) setState({ status: "error" });
      });
    return () => {
      stale = true;
    };
  }, [attempt]);

  const retry = useCallback(() => setAttempt((n) => n + 1), []);

  // A string, so the polling only restarts when the set of running searches changes
  const runningIds =
    state.status === "loaded"
      ? state.searches.filter((s) => s.status === "running").map((s) => s.id).join()
      : "";

  // Lets the polling read the latest loaded searches without restarting on every state change
  const loadedSearches = useRef<Search[]>([]);
  useEffect(() => {
    loadedSearches.current = state.status === "loaded" ? state.searches : [];
  }, [state]);

  useEffect(() => {
    if (runningIds === "") return;
    let stale = false;
    const stopPolling = startPolling(async () => {
      const refreshed = await fetchRunning(loadedSearches.current, listSearches);
      if (!stale) {
        setState((current) =>
          current.status === "loaded"
            ? { ...current, searches: mergeRefreshed(current.searches, refreshed) }
            : current
        );
      }
      return true;
    });
    return () => {
      stale = true;
      stopPolling();
    };
  }, [runningIds]);

  const loadMore = useCallback(() => {
    if (state.status !== "loaded" || state.nextCursor === null || state.loadingMore) return;
    const { nextCursor } = state;
    setState({ ...state, loadingMore: true, moreFailed: false });
    listSearches(nextCursor)
      .then((page) =>
        setState((current) =>
          current.status === "loaded"
            ? {
                status: "loaded",
                searches: [...current.searches, ...page.searches],
                nextCursor: page.nextCursor,
                loadingMore: false,
                moreFailed: false,
              }
            : current
        )
      )
      .catch(() =>
        setState((current) =>
          current.status === "loaded" ? { ...current, loadingMore: false, moreFailed: true } : current
        )
      );
  }, [state]);

  return { state, loadMore, retry };
}
