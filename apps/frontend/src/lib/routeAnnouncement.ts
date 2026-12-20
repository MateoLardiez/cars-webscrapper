// What to announce when the document title changes. The title the page loaded with (previous
// === null) is not announced: screen readers already read it on a full page load.
export function routeAnnouncement(previous: string | null, current: string): string | null {
  if (previous === null || previous === current) return null;
  return current;
}
