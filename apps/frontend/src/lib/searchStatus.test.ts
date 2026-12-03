import { describe, expect, it } from "vitest";
import type { SiteStatus } from "@cars-webscrapper/shared";
import { CANCELLED_REASON, cancelSites, isCancelledSearch, isCancelledSite } from "./searchStatus";

describe("isCancelledSite", () => {
  it("does not count a cancelled site as an error", () => {
    expect(isCancelledSite({ status: "failed", reason: CANCELLED_REASON })).toBe(true);
  });

  it("keeps a real site failure as an error", () => {
    expect(isCancelledSite({ status: "failed", reason: "Sin adaptador" })).toBe(false);
  });
});

describe("isCancelledSearch", () => {
  it("recognizes a search the backend saved as cancelled", () => {
    expect(isCancelledSearch({ status: "failed", failureReason: CANCELLED_REASON })).toBe(true);
  });

  it("does not count a real failure as cancelled", () => {
    expect(isCancelledSearch({ status: "failed", failureReason: "Kavak no responde" })).toBe(false);
  });

  it("does not count a finished or timed out search as cancelled", () => {
    expect(isCancelledSearch({ status: "done", failureReason: null })).toBe(false);
    expect(isCancelledSearch({ status: "timeout", failureReason: CANCELLED_REASON })).toBe(false);
  });
});

describe("cancelSites", () => {
  it("marks the sites still running as failed with the cancel reason", () => {
    const sites: SiteStatus[] = [
      { site: "kavak", status: "running", carsFound: 2, unreadable: 0, reason: null },
    ];

    expect(cancelSites(sites)).toEqual([
      { site: "kavak", status: "failed", carsFound: 2, unreadable: 0, reason: CANCELLED_REASON },
    ]);
  });

  it("keeps the sites that already finished as they were", () => {
    const finished: SiteStatus = { site: "kavak", status: "done", carsFound: 5, unreadable: 1, reason: null };

    expect(cancelSites([finished])).toEqual([finished]);
  });
});
