// What a shutdown needs from the process. Injected so the order can be tested
// without starting a server or exiting the test runner
export type ShutdownDeps = {
  // Stops accepting connections. The callback runs once the open ones have ended
  server: { close(callback: (error?: Error) => void): unknown };
  // Resolves once every running search has stored its final status
  cancelSearches: () => Promise<unknown>;
  disconnectDb: () => Promise<unknown>;
  exit: (code: number) => void;
  // Docker sends SIGKILL 10 s after SIGTERM by default, so this must stay below that
  forceExitAfterMs: number;
  // A signal this soon after the first one is the same keypress, delivered twice
  repeatWindowMs: number;
};

// Returns the handler for SIGTERM and SIGINT. The first signal shuts down in order.
// A signal after the repeat window, while that is still running, exits at once
export function createShutdown(deps: ShutdownDeps): () => void {
  let firstSignalAt: number | null = null;

  const start = () => {
    const finish = (code: number) => {
      clearTimeout(timer);
      deps.exit(code);
    };
    const timer = setTimeout(() => finish(1), deps.forceExitAfterMs);

    // Closing first, so no new connection arrives while the running searches are cancelled
    const closed = new Promise<void>((resolve) => {
      deps.server.close(() => resolve());
    });
    const cancelled = deps.cancelSearches();

    // The database goes last: every cancelled search must have written its final status
    Promise.all([closed, cancelled])
      .then(() => deps.disconnectDb())
      .then(
        () => finish(0),
        () => finish(1),
      );
  };

  return () => {
    const now = Date.now();
    if (firstSignalAt === null) {
      firstSignalAt = now;
      start();
      return;
    }
    if (now - firstSignalAt < deps.repeatWindowMs) return;
    deps.exit(1);
  };
}
