import { describe, expect, it } from "vitest";

import { returnRouteReportOf, routeTotal } from "./returnRoutes";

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
  });
});
