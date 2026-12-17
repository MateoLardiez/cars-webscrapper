import { useEffect } from "react";
import { pageTitle } from "../lib/pageTitle.js";

// Not React's <title>: it would be a second one next to the initial title of index.html
export function useDocumentTitle(page: string): void {
  useEffect(() => {
    document.title = pageTitle(page);
  }, [page]);
}
