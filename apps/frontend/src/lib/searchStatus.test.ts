import { describe, expect, it } from "vitest";
import { CANCELLED_REASON, type SiteStatus } from "@cars-webscrapper/shared";
import {
  cancelSites,
  describeActivity,
  describeDoneSite,
  describeFailureDetail,
  describeHistoryCarCount,
  failUnfinishedSites,
  isCancelledSearch,
  isCancelledSite,
  isPartialSite,
  showsFailureReason,
} from "./searchStatus";

describe("showsFailureReason", () => {
  const done: SiteStatus = { site: "kavak", status: "done", carsFound: 5, unreadable: 0, missingData: 0, reason: null };
  const failed: SiteStatus = { site: "carone", status: "failed", carsFound: 0, unreadable: 0, missingData: 0, reason: "timeout" };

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

describe("describeHistoryCarCount", () => {
  it("hides the count of a search still running", () => {
    expect(describeHistoryCarCount({ status: "running", carsFound: 0 })).toBe("—");
  });

  it("shows the count of a closed search, zero included", () => {
    expect(describeHistoryCarCount({ status: "done", carsFound: 12 })).toBe("12");
    expect(describeHistoryCarCount({ status: "failed", carsFound: 0 })).toBe("0");
    expect(describeHistoryCarCount({ status: "timeout", carsFound: 3 })).toBe("3");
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
    expect(describeDoneSite({ status: "done", carsFound: 5, unreadable: 0, missingData: 0 })).toBe("5 autos");
  });

  it("warns that the cars of a truncated site are partial", () => {
    expect(describeDoneSite({ status: "done", carsFound: 5, unreadable: 0, missingData: 0, truncated: true })).toBe(
      "5 autos · resultados parciales: se cortó antes de leer todas las páginas"
    );
  });

  it("uses the singular for a single car and the plural for zero or two", () => {
    expect(describeDoneSite({ status: "done", carsFound: 1, unreadable: 0, missingData: 0 })).toBe("1 auto");
    expect(describeDoneSite({ status: "done", carsFound: 0, unreadable: 0, missingData: 0 })).toBe("0 autos");
    expect(describeDoneSite({ status: "done", carsFound: 2, unreadable: 0, missingData: 0 })).toBe("2 autos");
  });

  it("says how many cars could not be read", () => {
    expect(describeDoneSite({ status: "done", carsFound: 120, unreadable: 3, missingData: 0 })).toBe("120 autos, 3 no se pudieron leer");
  });

  it("uses the singular for a single unreadable car", () => {
    expect(describeDoneSite({ status: "done", carsFound: 120, unreadable: 1, missingData: 0 })).toBe("120 autos, 1 no se pudo leer");
  });

  it("keeps the unreadable count of a truncated site", () => {
    expect(describeDoneSite({ status: "done", carsFound: 5, unreadable: 2, missingData: 0, truncated: true })).toBe(
      "5 autos, 2 no se pudieron leer · resultados parciales: se cortó antes de leer todas las páginas"
    );
  });
});

describe("cars skipped for missing data", () => {
  const site = { status: "done" as const, carsFound: 7, unreadable: 0, missingData: 9 };

  it("adds their count to a done site", () => {
    expect(describeDoneSite(site)).toBe("7 autos · 9 descartados por falta de datos");
    expect(describeDoneSite({ ...site, missingData: 1, truncated: true })).toBe(
      "7 autos · 1 descartado por falta de datos · resultados parciales: se cortó antes de leer todas las páginas"
    );
  });

  it("adds their count to a failed site", () => {
    expect(describeFailureDetail({ ...site, status: "failed", reason: "timeout" })).toBe(
      " (7 autos guardados antes del error) · 9 descartados por falta de datos"
    );
  });
});

describe("describeFailureDetail", () => {
  it("adds nothing to a failure without saved or unreadable cars", () => {
    expect(describeFailureDetail({ status: "failed", reason: "timeout", carsFound: 0, unreadable: 0, missingData: 0 })).toBe("");
  });

  it("says how many cars were saved before the error", () => {
    expect(describeFailureDetail({ status: "failed", reason: "timeout", carsFound: 5, unreadable: 0, missingData: 0 })).toBe(
      " (5 autos guardados antes del error)"
    );
  });

  it("agrees the saved participle with a single car", () => {
    expect(describeFailureDetail({ status: "failed", reason: "timeout", carsFound: 1, unreadable: 0, missingData: 0 })).toBe(
      " (1 auto guardado antes del error)"
    );
    expect(describeFailureDetail({ status: "failed", reason: "timeout", carsFound: 1, unreadable: 2, missingData: 0 })).toBe(
      " (1 auto guardado antes del error, 2 no se pudieron leer)"
    );
  });

  it("uses the singular for one car in a cancellation", () => {
    expect(describeFailureDetail({ status: "failed", reason: CANCELLED_REASON, carsFound: 1, unreadable: 1, missingData: 0 })).toBe(
      " (1 auto, 1 no se pudo leer)"
    );
  });

  it("adds the unreadable cars to the saved ones", () => {
    expect(describeFailureDetail({ status: "failed", reason: "timeout", carsFound: 120, unreadable: 3, missingData: 0 })).toBe(
      " (120 autos guardados antes del error, 3 no se pudieron leer)"
    );
  });

  it("names the unreadable cars when none was saved", () => {
    expect(describeFailureDetail({ status: "failed", reason: "timeout", carsFound: 0, unreadable: 3, missingData: 0 })).toBe(
      " (3 autos no se pudieron leer)"
    );
    expect(describeFailureDetail({ status: "failed", reason: "timeout", carsFound: 0, unreadable: 1, missingData: 0 })).toBe(
      " (1 auto no se pudo leer)"
    );
  });

  it("adds nothing to a cancelled site that read everything", () => {
    expect(describeFailureDetail({ status: "failed", reason: CANCELLED_REASON, carsFound: 5, unreadable: 0, missingData: 0 })).toBe("");
  });

  it("does not call a cancellation an error", () => {
    expect(describeFailureDetail({ status: "failed", reason: CANCELLED_REASON, carsFound: 5, unreadable: 2, missingData: 0 })).toBe(
      " (5 autos, 2 no se pudieron leer)"
    );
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
      { site: "kavak", status: "running", carsFound: 2, unreadable: 0, missingData: 0, reason: null },
    ];

    expect(cancelSites(sites)).toEqual([
      { site: "kavak", status: "failed", carsFound: 2, unreadable: 0, missingData: 0, reason: CANCELLED_REASON },
    ]);
  });

  it("marks the sites still pending as cancelled too", () => {
    const sites: SiteStatus[] = [
      { site: "kavak", status: "pending", carsFound: 0, unreadable: 0, missingData: 0, reason: null },
    ];

    expect(cancelSites(sites)).toEqual([
      { site: "kavak", status: "failed", carsFound: 0, unreadable: 0, missingData: 0, reason: CANCELLED_REASON },
    ]);
  });

  it("keeps the sites that already finished as they were", () => {
    const finished: SiteStatus = { site: "kavak", status: "done", carsFound: 5, unreadable: 1, missingData: 0, reason: null };

    expect(cancelSites([finished])).toEqual([finished]);
  });
});

describe("failUnfinishedSites", () => {
  it("fails the unfinished sites with the given reason and keeps the rest", () => {
    const finished: SiteStatus = { site: "kavak", status: "done", carsFound: 5, unreadable: 0, missingData: 0, reason: null };
    const running: SiteStatus = { site: "carone", status: "running", carsFound: 1, unreadable: 0, missingData: 0, reason: null };

    expect(failUnfinishedSites([finished, running], "connection lost")).toEqual([
      finished,
      { ...running, status: "failed", reason: "connection lost" },
    ]);
  });
});

describe("describeActivity", () => {
  it("puts the display name of the site in front of the text", () => {
    expect(describeActivity({ site: "grupoquijada", text: "Leyendo 3 publicaciones" })).toBe(
      "Grupo Quijada · Leyendo 3 publicaciones"
    );
  });

  it("shows the text as it is when the event has no site", () => {
    expect(describeActivity({ text: "Página 1: 10 publicaciones" })).toBe("Página 1: 10 publicaciones");
  });
});
