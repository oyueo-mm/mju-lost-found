// Operations brief (scripts/context/ops-brief.mjs): pure classification only, no GitHub.
import { describe, expect, it } from "vitest";
import { classifyPrs, classifyRuns, classifyTasks, smokeFindings, summarize, render, LIMITS } from "./ops-brief.mjs";

const NOW = Date.parse("2026-12-16T20:00:00Z");
const ago = (min: number) => new Date(NOW - min * 60000).toISOString();

describe("classifyPrs", () => {
  const pr = (over: Record<string, unknown>) => ({ number: 1, title: "t", risk: "medium", codes: [], guard: { owner: [] }, ...over });

  it("flags a fix-needed PR for the authoring agent at once", () => {
    const [f] = classifyPrs([pr({ cause: "fix", codes: ["ci-failed"] })], { 1: ago(5) }, NOW);
    expect(f).toMatchObject({ kind: "pr-fix", who: "agent", pr: 1 });
  });

  it("flags missing verification only after the wait limit", () => {
    expect(classifyPrs([pr({ cause: "verify" })], { 1: ago(LIMITS.verifyMin - 1) }, NOW)).toEqual([]);
    expect(classifyPrs([pr({ cause: "verify" })], { 1: ago(LIMITS.verifyMin) }, NOW)[0]).toMatchObject({ kind: "pr-verify", who: "agent" });
  });

  it("routes owner-merge PRs to the owner and auto-eligible ready PRs to a merge-stall check", () => {
    expect(classifyPrs([pr({ cause: "owner", guard: { owner: ["high"] } })], {}, NOW)[0]).toMatchObject({ kind: "pr-owner", who: "owner" });
    expect(classifyPrs([pr({ cause: "owner", since: ago(LIMITS.autoReadyMin - 1) })], {}, NOW)).toEqual([]);
    expect(classifyPrs([pr({ cause: "owner", since: ago(LIMITS.autoReadyMin + 5) })], {}, NOW)[0]).toMatchObject({ kind: "pr-merge-stall", minutes: LIMITS.autoReadyMin + 5 });
  });

  it("routes delegated decisions to the operations model, never to the owner (DECISION-AUTHORITY.md)", () => {
    expect(classifyPrs([pr({ cause: "owner", guard: { owner: [], ops: ["ops:decision-missing"] } })], {}, NOW)[0]).toMatchObject({ kind: "pr-ops", who: "agent" });
    expect(classifyPrs([pr({ cause: "fix", codes: ["ci-failed"], guard: { owner: [], ops: ["ops:decision-missing"] } })], {}, NOW)[0]).toMatchObject({ kind: "pr-fix" });
    expect(classifyPrs([pr({ cause: "owner", guard: { owner: ["escalated:security:privacy"], ops: [] } })], {}, NOW)[0]).toMatchObject({ kind: "pr-owner", who: "owner" });
  });

  it("treats long CI/GitHub waits as stalls and ignores held PRs", () => {
    expect(classifyPrs([pr({ cause: "ci" })], { 1: ago(LIMITS.ciMin + 1) }, NOW)[0]).toMatchObject({ kind: "pr-ci-stall" });
    expect(classifyPrs([pr({ cause: "hold" })], { 1: ago(10_000) }, NOW)).toEqual([]);
  });
});

describe("classifyRuns", () => {
  const run = (name: string, conclusion: string | null, min: number, id = min) => ({ id, name, conclusion, head_sha: "a".repeat(40), created_at: ago(min) });

  it("keeps a failure only until a later run of the same workflow succeeds", () => {
    const r = classifyRuns([run("CI", "failure", 30), run("Deploy Preview", "startup_failure", 40), run("CI", "success", 10)], [], null, NOW);
    expect(Object.keys(r.failures)).toEqual(["Deploy Preview"]);
  });

  it("ignores cancelled/skipped runs and anything older than 24 hours", () => {
    const r = classifyRuns([run("Auto merge", "cancelled", 5), run("Auto merge", "skipped", 6), run("CI", "failure", 25 * 60)], [], null, NOW);
    expect(r.failures).toEqual({});
  });

  it("counts Preview deployments (not runs) and reports the cap only when known", () => {
    const deps = [{ created_at: ago(60) }, { created_at: ago(23 * 60) }, { created_at: ago(25 * 60) }];
    expect(classifyRuns([], deps, { sha: "b".repeat(40), created_at: ago(60) }, NOW)).toMatchObject({ previewsToday: 2, cap: null, capReached: false, lastPreviewSha: "b".repeat(40) });
    expect(classifyRuns([], deps, null, NOW, 2).capReached).toBe(true);
  });
});

describe("smokeFindings", () => {
  it("reports a failed browser smoke step even though the run is green (continue-on-error)", () => {
    const jobs = [{ steps: [{ name: "Deploy (scripts/deployments/deploy.mjs preview)", conclusion: "success" }, { name: "Preview smoke", conclusion: "failure" }] }];
    expect(smokeFindings(jobs, 7)).toEqual([expect.objectContaining({ kind: "preview-smoke-failed", who: "agent", runs: [7] })]);
    expect(smokeFindings([{ steps: [{ name: "Preview smoke", conclusion: "skipped" }] }], 7)).toEqual([]);
    expect(smokeFindings([], null)).toEqual([]);
  });
});

describe("classifyTasks", () => {
  const rec = (id: string, over: Record<string, unknown>) => ({ record: { id, status: "in_progress", prs: [], updated_at: ago(60), ...over } });

  it("flags an active record whose PRs are all closed after a day, but not while one is open", () => {
    const entries = [rec("A", { prs: [1, 2], updated_at: ago(25 * 60) }), rec("B", { prs: [1, 3], updated_at: ago(25 * 60) })];
    const t = classifyTasks(entries, { 1: "merged", 2: "closed", 3: "open" }, NOW);
    expect(t.findings).toEqual([expect.objectContaining({ kind: "task-done-unrecorded", task: "A" })]);
    expect(t.prsToCheck.sort()).toEqual([1, 2, 3]);
  });

  it("flags long-idle active records, skips finished ones, and lists owner actions", () => {
    const entries = [
      rec("OLD", { updated_at: ago(LIMITS.taskStaleH * 60) }),
      rec("DONE", { status: "done", updated_at: ago(1000 * 60) }),
      rec("WAIT", { status: "review", wait: { kind: "user_action", detail: "병합", action: "소유자 병합" } }),
      { record: null },
    ];
    const t = classifyTasks(entries, {}, NOW);
    expect(t.findings.map((f: { task: string }) => f.task)).toEqual(["OLD"]);
    expect(t.owner).toEqual([{ task: "WAIT", detail: "병합", action: "소유자 병합" }]);
  });
});

describe("summarize/render", () => {
  it("orders agent work first and only reports policy drift when the install is behind", () => {
    const runs = classifyRuns([], [], null, NOW);
    const tasks = { findings: [{ kind: "task-stale", who: "agent", task: "X", hours: 80, action: "a" }], owner: [{ task: "Y", detail: "d", action: null }] };
    const s = summarize({ prs: [{ kind: "pr-owner", who: "owner", pr: 9, title: "t", action: "o" }], runs, tasks, policy: { state: "update", tip: "c".repeat(40) } });
    expect(s.items.map((i: { kind: string }) => i.kind)).toEqual(["task-stale", "pr-owner", "policy-drift", "owner-action"]);
    expect(s).toMatchObject({ agent: 1, owner: 3 });
    expect(summarize({ runs, tasks: { findings: [], owner: [] }, policy: { state: "latest", tip: "" } }).items).toEqual([]);
  });

  it("does not ask an agent to act on a Preview lag when the daily cap is known to be reached", () => {
    const runs = classifyRuns([], [{ created_at: ago(5) }], null, NOW, 1);
    expect(summarize({ runs, appLag: ["src/a.ts"], tasks: { findings: [], owner: [] } }).items[0]).toMatchObject({ kind: "preview-lag", who: "none" });
  });

  it("renders a quiet brief when nothing is stuck", () => {
    const runs = classifyRuns([], [], null, NOW);
    const text = render({ runs, openPrs: 0, activeTasks: 0, policy: null, summary: summarize({ runs, tasks: { findings: [], owner: [] } }) });
    expect(text).toContain("정체·실패 없음");
    expect(text).toContain("에이전트 0건, 소유자 0건");
  });
});
