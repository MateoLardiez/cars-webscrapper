import { describe, expect, it } from "vitest";
import type { FeedEvent } from "@cars-webscrapper/shared";
import { EMPTY_FEED, appendCapped, isAtBottom, type Feed } from "./activityFeed.js";

const thought = (text: string): FeedEvent => ({ type: "agent_thinking", text });

function feedOf(count: number, max: number): Feed {
  let feed = EMPTY_FEED;
  for (let i = 0; i < count; i++) feed = appendCapped(feed, thought(String(i)), max);
  return feed;
}

const texts = (feed: Feed) => feed.entries.map((e) => (e.event.type === "agent_thinking" ? e.event.text : null));

describe("appendCapped", () => {
  it("keeps every event while under the limit", () => {
    const feed = feedOf(3, 3);
    expect(texts(feed)).toEqual(["0", "1", "2"]);
    expect(feed.hidden).toBe(0);
  });

  it("drops the oldest events over the limit and counts them", () => {
    const feed = feedOf(5, 3);
    expect(texts(feed)).toEqual(["2", "3", "4"]);
    expect(feed.hidden).toBe(2);
  });

  it("gives each event an id that does not change when older ones are dropped", () => {
    expect(feedOf(3, 3).entries.map((e) => e.id)).toEqual([0, 1, 2]);
    expect(feedOf(5, 3).entries.map((e) => e.id)).toEqual([2, 3, 4]);
  });

  it("does not modify the feed it receives", () => {
    const feed = feedOf(3, 3);
    appendCapped(feed, thought("new"), 3);
    expect(texts(feed)).toEqual(["0", "1", "2"]);
    expect(feed.hidden).toBe(0);
  });
});

describe("isAtBottom", () => {
  it("is true at the end of the list, allowing a few pixels of rounding", () => {
    expect(isAtBottom({ scrollTop: 520, clientHeight: 480, scrollHeight: 1000 })).toBe(true);
    expect(isAtBottom({ scrollTop: 505, clientHeight: 480, scrollHeight: 1000 })).toBe(true);
  });

  it("is true when the list is too short to scroll", () => {
    expect(isAtBottom({ scrollTop: 0, clientHeight: 100, scrollHeight: 100 })).toBe(true);
  });

  it("is false once the user scrolled up", () => {
    expect(isAtBottom({ scrollTop: 400, clientHeight: 480, scrollHeight: 1000 })).toBe(false);
  });
});
