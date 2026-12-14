import { createContext, useContext, type ReactNode } from "react";
import { useSearchStream } from "../hooks/useSearchStream.js";

const SearchStreamContext = createContext<ReturnType<typeof useSearchStream> | null>(null);

// Holds the search above the routes, so it outlives the page that launched it
export function SearchStreamProvider({ children }: { children: ReactNode }) {
  const search = useSearchStream();
  return <SearchStreamContext value={search}>{children}</SearchStreamContext>;
}

export function useSearchStreamContext() {
  const search = useContext(SearchStreamContext);
  if (!search) throw new Error("useSearchStreamContext needs a SearchStreamProvider");
  return search;
}
