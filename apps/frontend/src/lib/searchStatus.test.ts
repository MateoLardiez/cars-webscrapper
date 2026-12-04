import { describe, expect, it } from "vitest";
import type { SiteStatus } from "@cars-webscrapper/shared";
import {
  CANCELLED_REASON,
  cancelSites,
  describeDoneSite,
  isCancelledSearch,
  isCancelledSite,
  isPartialSite,
  showsFailureReason,
} from "./searchStatus";

describe("showsFailureReason", () => {
  const done: SiteStatus = { site: "kavak", status: "done", carsFound: 5, unreadable: 0, reason: null };
  const failed: SiteStatus = { site: "carone", status: "failed", carsFound: 0, unreadable: 0, reason: "timeout" };

  it("shows the reason of a search without per-site results", () => {
    expect(showsFailureReason({ status: "failed", failureReason: "kavak: timeout", sites: [] })).toBe(true);
  });

  it("shows the reason when no site in the list explains it", () => {
    expect(showsFailureReason({ status: "failed", failureReason: "Database error", sites: [done] })).toBe(true);
  });

  it("shows a reason that is not the one of the failed sites", () => {
    expect(showsFailureReason({ status: "failed", failureReason: "Database error", sites: [done, failed] })).toBe(true);
  });

  it("does not repeat a failure the site list already shows", () => {
    expect(showsFailureReason({ status: "done", failureReason: "carone: timeout", sites: [done, failed] })).toBe(false);
  });

  it("does not repeat the failures of several sites", () => {
    const other: SiteStatus = { ...failed, site: "avec", reason: "HTTP 500" };

    expect(
      showsFailureReason({ status: "failed", failureReason: "carone: timeout; avec: HTTP 500", sites: [failed, other] })
    ).toBe(false);
  });

  it("shows nothing without a reason or for a cancelled search", () => {
    expect(showsFailureReason({ status: "done", failureReason: null, sites: [] })).toBe(false);
    expect(showsFailureReason({ status: "failed", failureReason: CANCELLED_REASON, sites: [] })).toBe(false);
  });
});

describe("isCancelledSite", () => {
  it("does not count a cancelled site as an error", () => {
    expect(isCancelledSite({ status: "failed", reason: CANCELLED_REASON })).toBe(true);
  });

  it("keeps a real site failure as an error", () => {
    expect(isCancelledSite({ status: "failed", reason: "Sin adaptador" })).toBe(false);
  });
});

describe("isPartialSite", () => {
  it("flags a done site that stopped before reading every results page", () => {
    expect(isPartialSite({ status: "done", truncated: true })).toBe(true);
  });

  it("does not flag a site that read everything", () => {
    expect(isPartialSite({ status: "done" })).toBe(false);
  });
});

describe("describeDoneSite", () => {
  it("says only the car count of a complete site", () => {
    expect(describeDoneSite({ status: "done", carsFound: 5 })).toBe("5 autos");
  });

  it("warns that the cars of a truncated site are partial", () => {
    expect(describeDoneSite({ status: "done", carsFound: 5, truncated: true })).toBe("5 autos · resultados parciales");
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

  it("marks the sites still pending as cancelled too", () => {
    const sites: SiteStatus[] = [
      { site: "kavak", status: "pending", carsFound: 0, unreadable: 0, reason: null },
    ];

    expect(cancelSites(sites)).toEqual([
      { site: "kavak", status: "failed", carsFound: 0, unreadable: 0, reason: CANCELLED_REASON },
    ]);
  });

  it("keeps the sites that already finished as they were", () => {
    const finished: SiteStatus = { site: "kavak", status: "done", carsFound: 5, unreadable: 1, reason: null };

    expect(cancelSites([finished])).toEqual([finished]);
  });
});
