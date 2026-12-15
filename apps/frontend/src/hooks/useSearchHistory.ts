import { useCallback, useEffect, useState } from "react";
import type { Search } from "@cars-webscrapper/shared";
import { listSearches } from "../lib/api.js";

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
