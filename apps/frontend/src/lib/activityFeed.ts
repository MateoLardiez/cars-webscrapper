import type { FeedEvent } from "@cars-webscrapper/shared";

/** A long search sends thousands of events: only the latest ones are kept and rendered. */
export const MAX_FEED_EVENTS = 300;

export interface FeedEntry {
  /** Position of the event in the search. Stays the same when older ones are dropped. */
  id: number;
  event: FeedEvent;
}

export interface Feed {
  entries: FeedEntry[];
  /** How many of the oldest events were dropped */
  hidden: number;
}

export const EMPTY_FEED: Feed = { entries: [], hidden: 0 };

export function appendCapped(feed: Feed, event: FeedEvent, max: number): Feed {
  const id = feed.hidden + feed.entries.length;
  const entries = [...feed.entries, { id, event }].slice(-max);
  return { entries, hidden: id + 1 - entries.length };
}

// Browsers report fractional scroll positions, so "at the end" needs some slack
const BOTTOM_SLACK_PX = 16;

export function isAtBottom({
  scrollTop,
  clientHeight,
  scrollHeight,
}: {
  scrollTop: number;
  clientHeight: number;
  scrollHeight: number;
}): boolean {
  return scrollHeight - scrollTop - clientHeight <= BOTTOM_SLACK_PX;
}
