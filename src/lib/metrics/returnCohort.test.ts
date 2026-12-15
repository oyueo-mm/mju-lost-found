import { describe, expect, it } from "vitest";

import { cohortStatsOf, durationText, kstWeekOf, returnCohortsOf, type CohortPost } from "./returnCohort";

const H = 3_600_000;
const D = 24 * H;
const NOW = Date.parse("2026-12-16T03:00:00Z"); // 2026-12-16 12:00 KST (Wednesday)
const post = (over: Partial<CohortPost> = {}): CohortPost => ({ type: "found", createdAt: NOW - 40 * D, campus: "인문캠퍼스", custody: false, done: false, doneAt: null, ...over });

describe("반환 코호트", () => {
  it("counts done posts, within-N rates over posts old enough, and completion times", () => {
    const posts = [
      post({ done: true, doneAt: NOW - 40 * D + 2 * H }), // 2h
      post({ done: true, doneAt: NOW - 40 * D + 10 * D }), // 10 days: within 30, not 7
      post({ done: true, doneAt: null }), // done before status history: no time
      post(), // still open
      post({ createdAt: NOW - 3 * D }), // too young for 7 days
      post({ createdAt: NOW - 3 * D, done: true, doneAt: NOW - 2 * D }),
    ];
    const s = cohortStatsOf(posts, NOW);
    expect(s.posts).toBe(6);
    expect(s.done).toBe(4);
    expect(s.timeUnknown).toBe(1);
    // old enough for 7 days and time known: 2h, 10d, open -> 1 of 3
    expect(s.within7).toEqual({ n: 1, d: 3 });
    expect(s.within30).toEqual({ n: 2, d: 3 });
    expect(s.times).toBe(3);
    expect(s.medianHours).toBeNull(); // fewer than 5 times
  });

  it("gives median and p75 from 5 completion times (nearest rank)", () => {
    const hours = [1, 2, 3, 4, 100];
    const s = cohortStatsOf(hours.map((h) => post({ done: true, doneAt: NOW - 40 * D + h * H })), NOW);
    expect(s.medianHours).toBe(3);
    expect(s.p75Hours).toBe(4);
  });

  it("a cohort too young for N days has nothing to divide by", () => {
    const s = cohortStatsOf([post({ createdAt: NOW - D })], NOW);
    expect(s.within7).toEqual({ n: 0, d: 0 });
    expect(s.within30).toEqual({ n: 0, d: 0 });
  });

  it("groups by KST registration week (Monday) and by kind, custody and campus", () => {
    // 2026-12-13 23:30 KST is Sunday -> week of Monday 12-07; 2026-12-14 00:10 KST -> week of 12-14
    expect(kstWeekOf(Date.parse("2026-12-13T14:30:00Z"))).toBe("2026-12-07");
    expect(kstWeekOf(Date.parse("2026-12-13T15:10:00Z"))).toBe("2026-12-14");
    const cohorts = returnCohortsOf(
      [
        post({ type: "lost", createdAt: Date.parse("2026-12-13T14:30:00Z") }),
        post({ custody: true, createdAt: Date.parse("2026-12-13T15:10:00Z"), campus: "자연캠퍼스" }),
        post({ createdAt: Date.parse("2026-12-15T00:00:00Z") }),
      ],
      NOW,
    );
    expect(cohorts.weeks.map((w) => [w.week, w.posts])).toEqual([
      ["2026-12-07", 1],
      ["2026-12-14", 2],
    ]);
    expect(cohorts.groups.map((g) => [g.key, g.posts])).toEqual([
      ["lost", 1],
      ["found", 2],
      ["found_custody", 1],
      ["found_self", 1],
      ["campus:인문캠퍼스", 2],
      ["campus:자연캠퍼스", 1],
    ]);
    expect(cohorts.total.posts).toBe(3);
  });

  it("drops empty groups and writes durations plainly", () => {
    expect(returnCohortsOf([post({ type: "lost" })], NOW).groups.map((g) => g.key)).toEqual(["lost", "campus:인문캠퍼스"]);
    expect(durationText(0.5)).toBe("1시간 미만");
    expect(durationText(5.4)).toBe("5시간");
    expect(durationText(48)).toBe("2일");
    expect(durationText(60)).toBe("2.5일");
    expect(durationText(24 * 12.4)).toBe("12일");
  });
});
