import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  counts: new Map<string, number>(),
  audience: "anon" as string,
  headers: new Map<string, string>(),
  tasks: [] as Promise<boolean>[],
  fail: false,
}));
vi.mock("next/headers", () => ({
  headers: async () => {
    if (state.fail) throw new Error("outside a request");
    return { get: (name: string) => state.headers.get(name) ?? null };
  },
}));
vi.mock("./record", () => ({
  addDailyCount: (metric: string, n = 1) => state.counts.set(metric, (state.counts.get(metric) ?? 0) + n),
  currentAudience: async () => state.audience,
  keepMetricsTask: (task: Promise<boolean>) => state.tasks.push(task),
  kstDay: () => "2026-12-11",
}));

import { admitSearch, MAX_NEW_TERMS_PER_DAY, MAX_TERMS_PER_CLIENT, recordSearchDemand, REPEAT_WINDOW_MS } from "./searchDemand";

let ip = 0;
beforeEach(() => {
  state.counts.clear();
  state.tasks.length = 0;
  state.audience = "anon";
  state.headers = new Map([
    ["user-agent", "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Safari/604.1"],
    ["x-forwarded-for", `198.51.100.${++ip}, 10.0.0.1`],
  ]);
});
const settle = async () => {
  await Promise.all(state.tasks);
};

describe("recordSearchDemand", () => {
  it("counts a member's or visitor's search once, with words only", async () => {
    recordSearchDemand({ board: "lost", q: "검정 지갑", total: 0, filtered: false });
    recordSearchDemand({ board: "lost", q: "검정  지갑 ", total: 0, filtered: false }); // the same words again (a refresh)
    await settle();
    expect(Object.fromEntries(state.counts)).toEqual({
      "search.demand.v1.lost.all": 1,
      "search.demand.v1.lost.zero": 1,
      "search.term.v1.lost.n.검정 지갑": 1,
      "search.term.v1.lost.z.검정 지갑": 1,
    });
    expect([...state.counts.keys()].some((k) => k.includes("198.51") || k.includes("iPhone"))).toBe(false);
  });

  it("stores no name or number from a search: vocabulary words, or only how many and whether they found anything", async () => {
    recordSearchDemand({ board: "lost", q: "학생증 홍길동", total: 0, filtered: false });
    recordSearchDemand({ board: "lost", q: "홍길동 60231234", total: 0, filtered: false });
    recordSearchDemand({ board: "lost", q: "김민지", total: 1, filtered: false });
    await settle();
    expect(Object.fromEntries(state.counts)).toEqual({
      "search.demand.v1.lost.all": 3,
      "search.demand.v1.lost.zero": 2,
      "search.demand.v1.lost.partial": 1,
      "search.term.v1.lost.p.학생증": 1,
      "search.demand.v1.lost.other": 2,
      "search.demand.v1.lost.otherzero": 1,
    });
    expect(JSON.stringify([...state.counts.keys()])).not.toMatch(/홍길동|김민지|6023/);
  });

  it("leaves admins, unclassified sign-ins and bots out", async () => {
    state.audience = "internal";
    recordSearchDemand({ board: "found", q: "에어팟", total: 1, filtered: false });
    await settle();
    state.audience = "unclassified";
    recordSearchDemand({ board: "found", q: "에어팟", total: 1, filtered: false });
    await settle();
    state.audience = "member";
    state.headers.set("user-agent", "Googlebot/2.1");
    recordSearchDemand({ board: "found", q: "에어팟", total: 1, filtered: false });
    await settle();
    expect(state.counts.size).toBe(0);
  });

  it("does nothing for empty words or an unknown board, and never throws", async () => {
    recordSearchDemand({ board: "found", q: "  ", total: 0, filtered: false });
    recordSearchDemand({ board: "admin", q: "지갑", total: 0, filtered: false });
    expect(state.tasks).toHaveLength(0);
    expect(() => recordSearchDemand({ board: "found", q: 123 as unknown as string, total: 0, filtered: false })).not.toThrow();
    expect(state.tasks).toHaveLength(0);
    state.fail = true; // outside a request: headers() throws
    expect(() => recordSearchDemand({ board: "found", q: "지갑", total: 0, filtered: false })).not.toThrow();
    expect(await Promise.all(state.tasks)).toEqual([false]);
    state.fail = false;
    expect(state.counts.size).toBe(0);
  });
});

describe("admitSearch (memory-only limits)", () => {
  const day = "2026-12-11";
  it("counts the same search from the same client again only after the repeat window", () => {
    const t0 = 1_800_000_000_000;
    expect(admitSearch("c1", "lost", "지갑", "지갑", day, t0).count).toBe(true);
    expect(admitSearch("c1", "lost", "지갑", "지갑", day, t0 + REPEAT_WINDOW_MS - 1).count).toBe(false);
    expect(admitSearch("c2", "lost", "지갑", "지갑", day, t0 + 1).count).toBe(true); // another person on the same network
    expect(admitSearch("c1", "found", "지갑", "지갑", day, t0 + 2).count).toBe(true); // another board
    expect(admitSearch("c1", "lost", "지갑", "지갑", day, t0 + REPEAT_WINDOW_MS).count).toBe(true);
  });

  it("tells searches apart by their whole text, also those with no vocabulary word", () => {
    const t0 = 1_800_000_000_000;
    expect(admitSearch("c3", "lost", "학생증 홍길동", "학생증", day, t0).count).toBe(true);
    expect(admitSearch("c3", "lost", "학생증 김민지", "학생증", day, t0 + 1).count).toBe(true);
    expect(admitSearch("c3", "lost", "홍길동", null, day, t0 + 2)).toEqual({ count: true, keepTerm: false });
    expect(admitSearch("c3", "lost", "김민지", null, day, t0 + 3)).toEqual({ count: true, keepTerm: false });
    expect(admitSearch("c3", "lost", "김민지", null, day, t0 + 4).count).toBe(false);
  });

  it("caps one client's searches a day", () => {
    const now = 1_800_000_000_000;
    for (let i = 0; i < MAX_TERMS_PER_CLIENT; i++) expect(admitSearch("cap", "all", `w${i}`, null, "2026-12-12", now).count).toBe(true);
    expect(admitSearch("cap", "all", "one more", null, "2026-12-12", now).count).toBe(false);
    expect(admitSearch("cap", "all", "next day", null, "2026-12-13", now).count).toBe(true);
  });

  it("stops adding new term names past the daily limit, still counting the search", () => {
    const now = 1_800_000_000_000;
    for (let i = 0; i < MAX_NEW_TERMS_PER_DAY; i++) admitSearch(`client${i}`, "all", `term${i}`, `term${i}`, "2026-12-14", now);
    expect(admitSearch("late", "all", "brand new", "brand new", "2026-12-14", now)).toEqual({ count: true, keepTerm: false });
    expect(admitSearch("late", "all", "term1", "term1", "2026-12-14", now)).toEqual({ count: true, keepTerm: true });
  });
});
