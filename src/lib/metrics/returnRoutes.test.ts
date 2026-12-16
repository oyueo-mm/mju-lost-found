import { describe, expect, it } from "vitest";

import { returnRouteReportOf, routeRowShown, routeTotal, routeWeeks } from "./returnRoutes";

describe("반환 경로 집계", () => {
  it("splits fixed names by board, route and member/staff, ignoring anything else", () => {
    const r = returnRouteReportOf(
      [
        ["return.route.v1.lost.desk.member", 3],
        ["return.route.v1.lost.desk.member", 2],
        ["return.route.v1.found.chat.member", 1],
        ["return.route.v1.found.other.internal", 4],
        ["return.route.v1.found.phone.member", 9], // not a route
        ["return.route.v1.found.desk.anon", 9], // not an audience
        ["return.route.v1.found.desk.member", -2],
      ],
      "2026-12-16",
    );
    expect(r.since).toBe("2026-12-16");
    expect(r.member.lost).toEqual({ chat: 0, desk: 5, direct: 0, other: 0 });
    expect(r.member.found).toEqual({ chat: 1, desk: 0, direct: 0, other: 0 });
    expect(r.internal.found.other).toBe(4);
    expect(routeTotal(r.member.lost)).toBe(5);
    expect(r.memberSince).toBe("2026-12-16"); // defaults to since
  });

  it("sums only whole Monday-to-Sunday weeks that have ended, and a row of 5 answers or more", () => {
    // 2026-12-14 is a Monday, 2026-12-15 (today) a Tuesday
    expect(routeWeeks("2026-11-16", "2026-12-16", "2026-12-15")).toEqual({ from: "2026-11-16", until: "2026-12-14", weeks: 4 });
    // a mid-week start skips to the next Monday; this week (still running) is never read
    expect(routeWeeks("2026-11-18", "2026-12-16", "2026-12-15")).toEqual({ from: "2026-11-23", until: "2026-12-14", weeks: 3 });
    expect(routeWeeks("2026-12-07", "2026-12-14", "2026-12-15")).toEqual({ from: "2026-12-07", until: "2026-12-14", weeks: 1 });
    // a single day, a 7-day span across two weeks, and the current week give nothing
    expect(routeWeeks("2026-12-15", "2026-12-16", "2026-12-15")).toBeNull();
    expect(routeWeeks("2026-12-09", "2026-12-16", "2026-12-15")).toBeNull();
    expect(routeWeeks("2026-12-14", "2026-12-21", "2026-12-15")).toBeNull();
    // the same week asked on Monday after it ended
    expect(routeWeeks("2026-12-14", "2026-12-21", "2026-12-21")).toEqual({ from: "2026-12-14", until: "2026-12-21", weeks: 1 });
    // two overlapping periods differ by whole weeks only
    const a = routeWeeks("2026-11-17", "2026-12-16", "2026-12-15")!;
    const b = routeWeeks("2026-11-18", "2026-12-16", "2026-12-15")!;
    expect(a).toEqual(b);
    expect(routeWeeks("bad", "2026-12-16", "2026-12-15")).toBeNull();
    expect(routeRowShown({ chat: 1, desk: 1, direct: 1, other: 1 })).toBe(false);
    expect(routeRowShown({ chat: 0, desk: 5, direct: 0, other: 0 })).toBe(true);
  });
});
