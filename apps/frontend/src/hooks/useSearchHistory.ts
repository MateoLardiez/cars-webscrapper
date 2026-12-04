import { useEffect, useState } from "react";
import type { Search } from "@cars-webscrapper/shared";
import { listSearches } from "../lib/api.js";

type SearchHistoryState =
  | { status: "loading" }
  | { status: "loaded"; searches: Search[] }
  | { status: "error" };

export function useSearchHistory(): SearchHistoryState {
  const [state, setState] = useState<SearchHistoryState>({ status: "loading" });

  useEffect(() => {
    listSearches()
      .then((searches) => setState({ status: "loaded", searches }))
      .catch(() => setState({ status: "error" }));
  }, []);

  return state;
}
