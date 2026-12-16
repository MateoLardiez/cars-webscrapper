import type { Search, SearchPage } from "@cars-webscrapper/shared";

// Only updates rows already loaded: adding new ones could leave a gap between them and the
// older pages, and the cursor of "load more" stays valid as it is
export function mergeRefreshed(loaded: Search[], refreshed: Search[]): Search[] {
  const byId = new Map(refreshed.map((search) => [search.id, search]));
  return loaded.map((search) => byId.get(search.id) ?? search);
}

// Reads again the pages that hold the running searches, which may not be the first one.
// `loaded` is newest first, and `load(cursor)` returns the searches with an id below the cursor.
export async function fetchRunning(
  loaded: Search[],
  load: (cursor: number) => Promise<SearchPage>
): Promise<Search[]> {
  const refreshed: Search[] = [];
  const seen = new Set<number>();
  for (const { id, status } of loaded) {
    if (status !== "running" || seen.has(id)) continue;
    const { searches } = await load(id + 1);
    for (const search of searches) seen.add(search.id);
    refreshed.push(...searches);
  }
  return refreshed;
}
