import { useCallback, useEffect, useState } from "react";
import type { Catalog } from "@cars-webscrapper/shared";
import { getCatalog } from "../lib/api.js";

export function useCatalog() {
  const [catalog, setCatalog] = useState<Catalog | null>(null);
  const [error, setError] = useState<string | null>(null);

  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let stale = false;
    setError(null);
    getCatalog()
      .then((loaded) => {
        if (!stale) setCatalog(loaded);
      })
      .catch((err: unknown) => {
        if (!stale) setError(err instanceof Error ? err.message : "Error desconocido");
      });
    return () => {
      stale = true;
    };
  }, [attempt]);

  const retry = useCallback(() => setAttempt((n) => n + 1), []);

  return { catalog, error, retry };
}
