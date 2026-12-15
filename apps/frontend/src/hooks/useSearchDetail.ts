import { useEffect, useState } from "react";
import type { SearchDetail, Car } from "@cars-webscrapper/shared";
import { getSearch } from "../lib/api.js";
import { isMissingSearch } from "../lib/loadError.js";

type SearchDetailState =
  | { status: "loading" }
  | { status: "loaded"; data: SearchDetail & { cars: Car[] } }
  | { status: "missing" }
  | { status: "error" };

// A null id is not a valid search id: nothing is requested and the search counts as missing
export function useSearchDetail(id: number | null): SearchDetailState {
  const [state, setState] = useState<SearchDetailState>(
    id === null ? { status: "missing" } : { status: "loading" },
  );

  useEffect(() => {
    if (id === null) {
      setState({ status: "missing" });
      return;
    }
    // The id may change before the answer arrives: a late one must not replace the current search
    let stale = false;
    setState({ status: "loading" });
    getSearch(id)
      .then((data) => {
        if (!stale) setState({ status: "loaded", data });
      })
      .catch((error: unknown) => {
        if (!stale) setState({ status: isMissingSearch(error) ? "missing" : "error" });
      });
    return () => {
      stale = true;
    };
  }, [id]);

  return state;
}
