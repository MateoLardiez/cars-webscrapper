// What a shutdown needs from the process. Injected so the order can be tested
// without starting a server or exiting the test runner
export type ShutdownDeps = {
  // Stops accepting connections. The callback runs once the open ones have ended
  server: { close(callback: (error?: Error) => void): unknown };
  cancelSearches: () => void;
  disconnectDb: () => Promise<unknown>;
  exit: (code: number) => void;
  // Docker sends SIGKILL 10 s after SIGTERM by default, so this must stay below that
  forceExitAfterMs: number;
};

// Returns the handler for SIGTERM and SIGINT. The first signal shuts down in order.
// A second signal, or running out of time, exits at once
export function createShutdown(deps: ShutdownDeps): () => void {
  let shuttingDown = false;

  return () => {
    if (shuttingDown) {
      deps.exit(1);
      return;
    }
    shuttingDown = true;

    const finish = (code: number) => {
      clearTimeout(timer);
      deps.exit(code);
    };
    const timer = setTimeout(() => finish(1), deps.forceExitAfterMs);

    // Closing first, so no new search can start while the running ones are cancelled.
    // Cancelling ends each response, which lets the server close
    const closed = new Promise<void>((resolve) => {
      deps.server.close(() => resolve());
    });
    deps.cancelSearches();

    // The database goes last: a cancelled search still writes its final status
    closed.then(() => deps.disconnectDb()).then(
      () => finish(0),
      () => finish(1),
    );
  };
}
