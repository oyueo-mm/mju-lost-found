import { describe, expect, it } from "vitest";

import { transitionReportOf } from "./transitions";
import { stepFrom, SESSION_IDLE_MS } from "./visits";

describe("화면 이동 report", () => {
  const totals: [string, number][] = [
    ["audience_v3.visit.step.home.search", 6],
    ["audience_v3.visit.step.home.post", 2],
    ["audience_v3.visit.step.search.post", 5],
    ["audience_v3.visit.step.post.write", 1],
    ["audience_v3.visit.start.page.home", 10],
    ["audience_v3.visit.flow.exit.home.mobile", 1],
    ["audience_v3.visit.flow.exit.home.pc", 1],
    ["audience_v3.visit.flow.exit.post.mobile", 4],
    ["audience_v3.visit.flow.exit.search.pc", -1], // mid-move bucket
    ["audience_v3.visit.step.home.unknown", 9], // not a screen kind
    ["audience_v3.visit.step.home", 9], // malformed
    ["visit.step.search.home", 1], // plain name is accepted too
  ];
  const report = transitionReportOf(totals, "2026-12-11");

  it("sums pairs, most frequent first, ignoring unknown names", () => {
    expect(report.steps).toBe(15);
    expect(report.pairs[0]).toEqual({ from: "home", to: "search", count: 6 });
    expect(report.pairs.map((p) => `${p.from}>${p.to}`)).toEqual(["home>search", "search>post", "home>post", "post>write", "search>home"]);
  });

  it("gives each screen its arrivals, next screens and end rate over (outbound + exits)", () => {
    const home = report.screens.find((s) => s.kind === "home")!;
    expect(home).toMatchObject({ entries: 10, inbound: 1, outbound: 8, exits: 2 });
    expect(home.exitRate).toBeCloseTo(0.2);
    expect(home.next).toEqual([{ to: "search", count: 6, share: 0.6 }, { to: "post", count: 2, share: 0.2 }]);
    const post = report.screens.find((s) => s.kind === "post")!;
    expect(post).toMatchObject({ inbound: 7, outbound: 1, exits: 4 });
    expect(post.exitRate).toBeCloseTo(0.8);
    const search = report.screens.find((s) => s.kind === "search")!;
    expect(search.exits).toBe(0); // a negative bucket counts as nothing
    expect(report.screens[0].kind).toBe("home");
    expect(report.screens.some((s) => s.kind === "admin" || s.kind === "chat")).toBe(false);
  });

  it("is empty, not failing, before collection", () => {
    expect(transitionReportOf([], null)).toEqual({ since: null, steps: 0, pairs: [], screens: [] });
  });
});

describe("stepFrom (the tab's previous screen)", () => {
  const now = 1_800_000_000_000;
  it("names the previous screen of a continuing view in the same tab", () => {
    expect(stepFrom({ kind: "home", at: now - 5000 }, false, now)).toBe("home");
  });
  it.each([
    ["a session start", { kind: "home", at: now - 5000 }, true],
    ["no previous view in this tab", null, false],
    ["an admin screen", { kind: "admin", at: now - 5000 }, false],
    ["an unknown kind", { kind: "/post/12", at: now - 5000 }, false],
    ["a stale previous view", { kind: "home", at: now - SESSION_IDLE_MS - 1 }, false],
    ["a clock that went back", { kind: "home", at: now + 1 }, false],
    ["a malformed time", { kind: "home", at: "yesterday" }, false],
  ])("gives nothing for %s", (_label, prev, start) => {
    expect(stepFrom(prev as { kind: unknown; at: unknown } | null, start as boolean, now)).toBeUndefined();
  });
});
