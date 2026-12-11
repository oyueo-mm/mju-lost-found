import { describe, expect, it } from "vitest";

import { funnelReportOf, stepsFor } from "./postFunnelReport";

describe("게시글 등록 전환 step to step", () => {
  const report = funnelReportOf([
    ["post_funnel.v1.lost.guest.enter", 100],
    ["post_funnel.v1.lost.guest.start", 60],
    ["post_funnel.v1.lost.guest.submit", 30],
    ["post_funnel.v1.lost.guest.login_start", 24],
    ["post_funnel.v1.lost.guest.login_success", 20],
    ["post_funnel.v1.lost.guest.complete", 18],
    ["post_funnel.v1.found.member.enter", 10],
    ["post_funnel.v1.found.member.start", 8],
    ["post_funnel.v1.found.member.submit", 8],
    ["post_funnel.v1.found.member.complete", 9], // a retry can complete without a fresh click
    ["visit.pv.anon", 999],
  ]);
  const column = (board: string, cohort: string) => report.find((c) => c.board === board && c.cohort === cohort)!;

  it("has four columns, and a member column skips the login stages", () => {
    expect(report.map((c) => `${c.board}.${c.cohort}`)).toEqual(["lost.guest", "lost.member", "found.guest", "found.member"]);
    expect(stepsFor("member")).toEqual(["enter", "start", "submit", "complete"]);
    expect(column("found", "member").stages.find((s) => s.step === "complete")!.previous).toBe("submit");
  });

  it("gives each stage its rate from the previous stage and the attempts that stopped there", () => {
    const stages = column("lost", "guest").stages;
    expect(stages[0]).toMatchObject({ step: "enter", count: 100, previous: null, rate: null, drop: null, ofEntered: 1 });
    expect(stages[1]).toMatchObject({ step: "start", rate: 0.6, drop: 40, ofEntered: 0.6 });
    expect(stages[2]).toMatchObject({ step: "submit", rate: 0.5, drop: 30 });
    expect(column("lost", "guest").biggestDrop).toBe("start");
  });

  it("never shows a negative drop, and no rate without a base", () => {
    const complete = column("found", "member").stages.at(-1)!;
    expect(complete.drop).toBe(0);
    expect(column("lost", "member").stages.every((s) => s.count === 0 && s.ofEntered === null && (s.rate === null))).toBe(true);
    expect(column("lost", "member").biggestDrop).toBeNull();
  });
});
