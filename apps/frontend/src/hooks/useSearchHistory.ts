import { useCallback, useEffect, useState } from "react";
import type { Search } from "@cars-webscrapper/shared";
import { listSearches } from "../lib/api.js";
import { startPolling } from "../lib/polling.js";
import { fetchRunning, mergeRefreshed } from "../lib/refreshHistory.js";

type SearchHistoryState =
  | { status: "loading" }
  | { status: "loaded"; searches: Search[]; nextCursor: number | null; loadingMore: boolean; moreFailed: boolean }
  | { status: "error" };

export function useSearchHistory(): { state: SearchHistoryState; loadMore: () => void } {
  const [state, setState] = useState<SearchHistoryState>({ status: "loading" });

  useEffect(() => {
    listSearches()
      .then((page) =>
        setState({ status: "loaded", ...page, loadingMore: false, moreFailed: false })
      )
      .catch(() => setState({ status: "error" }));
  }, []);

  // A string, so the polling only restarts when the set of running searches changes
  const runningIds =
    state.status === "loaded"
      ? state.searches.filter((s) => s.status === "running").map((s) => s.id).join()
      : "";

  useEffect(() => {
    if (runningIds === "" || state.status !== "loaded") return;
    const { searches } = state;
    let stale = false;
    const stopPolling = startPolling(async () => {
      const refreshed = await fetchRunning(searches, listSearches);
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
    // `searches` is only read for the running ids, which `runningIds` already tracks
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

  return { state, loadMore };
}
