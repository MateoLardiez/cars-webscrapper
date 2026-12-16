const POLL_INTERVAL_MS = 3000;

interface Options {
  intervalMs?: number;
  isHidden?: () => boolean;
}

// Calls `task` every interval until it resolves to false or the returned function is called.
// The next wait starts when the request answers, so requests never pile up, and a failed one
// is retried. While the page is hidden no request is made.
export function startPolling(
  task: () => Promise<boolean>,
  { intervalMs = POLL_INTERVAL_MS, isHidden = () => document.visibilityState === "hidden" }: Options = {}
): () => void {
  let stopped = false;
  let timer: ReturnType<typeof setTimeout>;

  const schedule = () => {
    timer = setTimeout(tick, intervalMs);
  };

  async function tick() {
    let more = true;
    if (!isHidden()) {
      try {
        more = await task();
      } catch {
        // Keep what is on screen and try again
      }
    }
    if (more && !stopped) schedule();
  }

  schedule();
  return () => {
    stopped = true;
    clearTimeout(timer);
  };
}
