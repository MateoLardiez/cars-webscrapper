import { useEffect, useState } from "react";
import { routeAnnouncement } from "../lib/routeAnnouncement.js";

// Navigating without a reload does not make screen readers read the new page, so the title is
// repeated in a live region. It follows document.title, so a detail page that completes its
// title after loading is announced too. Render it after the pages: their effects set the title
// first, and that title (the initial load) is then the one it starts from.
export function RouteAnnouncer() {
  const [message, setMessage] = useState("");

  useEffect(() => {
    const titleElement = document.querySelector("title");
    if (!titleElement) return;
    let previous: string | null = document.title;
    const observer = new MutationObserver(() => {
      const next = routeAnnouncement(previous, document.title);
      previous = document.title;
      if (next !== null) setMessage(next);
    });
    observer.observe(titleElement, { childList: true, characterData: true, subtree: true });
    return () => observer.disconnect();
  }, []);

  return (
    <div role="status" aria-live="polite" className="sr-only">
      {message}
    </div>
  );
}
