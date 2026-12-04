// The server answered, but not with a successful response
export class HttpError extends Error {
  constructor(readonly status: number) {
    super(`HTTP ${status}`);
    this.name = "HttpError";
  }
}

// 404: there is no search with that id. 400: the id of the link is not even valid.
// Anything else means the search may exist but could not be loaded.
export function isMissingSearch(error: unknown): boolean {
  return error instanceof HttpError && (error.status === 404 || error.status === 400);
}
