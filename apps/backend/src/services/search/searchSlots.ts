const DEFAULT_MAX_CONCURRENT_SEARCHES = 2;

// Invalid or missing values fall back to the default: a typo must not disable the limit
export function maxConcurrentSearches(): number {
  const parsed = Number(process.env["MAX_CONCURRENT_SEARCHES"]);
  return Number.isInteger(parsed) && parsed >= 1 ? parsed : DEFAULT_MAX_CONCURRENT_SEARCHES;
}

let active = 0;

// Returns a release function, or null when every slot is taken. The release is idempotent
export function tryAcquireSearchSlot(): (() => void) | null {
  if (active >= maxConcurrentSearches()) return null;
  active += 1;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    active -= 1;
  };
}
