// Operations brief (scripts/context/ops-brief.mjs): pure classification only, no GitHub.
import { describe, expect, it } from "vitest";
import { appLagFromMerges, classifyPrs, classifyRuns, classifyTasks, freezeFinding, smokeFindings, staleApprovals, summarize, render, withApprovalState, LIMITS } from "./ops-brief.mjs";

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

describe("owner approvals (2026-12-21: send the owner only to an Actions run that can be approved now)", () => {
  const H = "a".repeat(40), OLD = "b".repeat(40);
  const owner = { kind: "pr-owner", who: "owner", pr: 9, title: "t", action: "o" };
  const run = (over: Record<string, unknown> = {}) => ({ id: 1, display_title: `소유자 승인 merge #9@${H}`, status: "waiting", conclusion: null, created_at: ago(30), updated_at: ago(30), html_url: "https://github.com/o/r/actions/runs/1", ...over });
  const jobs = (review: string, approve: string) => ({ 1: [{ name: "review", status: "completed", conclusion: review }, { name: "approve", status: approve, conclusion: null }] });

  it("gives the owner the run link only when the review passed and the run waits at the environment", () => {
    const [f] = withApprovalState([owner], { 9: H }, [run()], jobs("success", "waiting"), NOW);
    expect(f).toMatchObject({ kind: "pr-owner-approve", who: "owner", url: "https://github.com/o/r/actions/runs/1" });
    expect(f.action).toContain("Review deployments");
  });

  it("routes a missing request, a failed review and a stall after approval to the agent", () => {
    expect(withApprovalState([owner], { 9: H }, [], {}, NOW)[0]).toMatchObject({ kind: "pr-owner-unrequested", who: "agent" });
    expect(withApprovalState([owner], { 9: H }, [run()], jobs("failure", "waiting"), NOW)[0]).toMatchObject({ kind: "pr-owner-review-failed", who: "agent" });
    expect(withApprovalState([owner], { 9: H }, [run({ status: "completed", conclusion: "success", updated_at: ago(5) })], {}, NOW)[0]).toMatchObject({ kind: "pr-owner-approved", who: "none" });
    expect(withApprovalState([owner], { 9: H }, [run({ status: "completed", conclusion: "success", updated_at: ago(LIMITS.autoReadyMin + 1) })], {}, NOW)[0]).toMatchObject({ kind: "pr-merge-stall", who: "agent" });
  });

  it("says why a request is missing when something besides the owner holds the PR (#157), never asking the owner to create it", () => {
    const [p] = classifyPrs([{ number: 9, title: "t", risk: "high", codes: [], cause: "owner", blockers: [], waiting: [], guard: { state: "pending", owner: ["escalated:security:privacy"], ops: ["ops:security-missing", "ops:decision-missing"] } }], {}, NOW);
    expect(p).toMatchObject({ kind: "pr-owner", gap: ["ops:security-missing", "ops:decision-missing"] });
    const [f] = withApprovalState([p], { 9: H }, [], {}, NOW);
    expect(f).toMatchObject({ kind: "pr-owner-blocked", who: "agent" });
    expect(f.url).toBeUndefined();
    expect(f.action).toContain("ops:security-missing");
    // nothing else holds it: the request was lost, the agent re-runs the executor
    expect(withApprovalState([{ ...p, gap: [] }], { 9: H }, [], {}, NOW)[0]).toMatchObject({ kind: "pr-owner-unrequested", who: "agent" });
    // a request that exists is judged by its run as before, whatever the gap says
    expect(withApprovalState([p], { 9: H }, [run()], jobs("success", "waiting"), NOW)[0]).toMatchObject({ kind: "pr-owner-approve", who: "owner" });
  });

  it("never offers a request made for an older head", () => {
    expect(withApprovalState([owner], { 9: H }, [run({ display_title: `소유자 승인 merge #9@${OLD}` })], jobs("success", "waiting"), NOW)[0]).toMatchObject({ kind: "pr-owner-unrequested" });
    expect(staleApprovals([run({ display_title: `소유자 승인 merge #9@${OLD}` }), run()], { 9: H })).toEqual([expect.objectContaining({ kind: "approval-stale", who: "none", pr: 9 })]);
  });

  it("lists every approvable link once, together, at the top of the brief", () => {
    const runs = classifyRuns([], [], null, NOW);
    const prs = withApprovalState([owner, { ...owner, pr: 10 }], { 9: H, 10: H }, [run(), run({ id: 2, display_title: `소유자 승인 merge #10@${H}`, html_url: "https://github.com/o/r/actions/runs/2" })], { ...jobs("success", "waiting"), 2: jobs("success", "waiting")[1] }, NOW);
    const text = render({ runs, openPrs: 2, activeTasks: 0, policy: null, summary: summarize({ runs, prs, tasks: { findings: [], owner: [] } }) });
    expect(text.indexOf("소유자 승인(지금 승인 가능")).toBeLessThan(text.indexOf("[소유자]"));
    expect(text).toContain("#9: https://github.com/o/r/actions/runs/1");
    expect(text).toContain("#10: https://github.com/o/r/actions/runs/2");
  });

  it("an integrity freeze: lookup-only is the agent's, others the owner's with the waiting clear run", () => {
    const st = { frozen: true, freeze: { issue: 147, key: "vercel:abc:no-pr", at: ago(60) } };
    expect(freezeFinding({ frozen: false }, false)).toEqual([]);
    expect(freezeFinding(st, true)[0]).toMatchObject({ who: "agent" });
    const clear = run({ display_title: "소유자 승인 clear #147@", created_at: ago(59) });
    expect(freezeFinding(st, false, [clear], jobs("success", "waiting"))[0]).toMatchObject({ kind: "integrity-clear-approve", who: "owner", url: "https://github.com/o/r/actions/runs/1" });
    expect(freezeFinding(st, false, [])[0]).toMatchObject({ who: "agent" });
  });

  it("a clear request is approvable only once its approve job waits (verify 2026-12-21 #150 blocker 2)", () => {
    const st = { frozen: true, freeze: { issue: 147, key: "vercel:abc:merged-by-x#9", at: ago(60) } };
    const clear = run({ display_title: "소유자 승인 clear #147@", created_at: ago(59) });
    const reviewing = { 1: [{ name: "review", status: "in_progress", conclusion: null }, { name: "approve", status: "queued", conclusion: null }] };
    for (const [j, want] of [[reviewing, { who: "none" }], [jobs("failure", "queued"), { who: "agent" }], [{}, { kind: "approval-unreadable", who: "agent" }]] as const) {
      const [f] = freezeFinding(st, false, [clear], j as Record<string, unknown[]>);
      expect(f).toMatchObject(want);
      expect((f as { url?: string }).url).toBeUndefined();
    }
  });

  it("a finished request is split by the job that ended it, and never listed as approvable (verify 2026-12-21 #150 blocker 1)", () => {
    const done = (review: string, approve: string | null, apply: string | null) => ({ 1: [
      { name: "review", status: "completed", conclusion: review },
      { name: "approve", status: "completed", conclusion: approve },
      { name: "apply", status: "completed", conclusion: apply },
    ] });
    const ended = run({ status: "completed", conclusion: "failure" });
    const cases: [Record<string, unknown[]>, string, string][] = [
      [done("failure", "skipped", "skipped"), "pr-owner-review-failed", "agent"],
      [done("success", "success", "failure"), "pr-owner-apply-failed", "agent"],
      [done("success", "failure", "skipped"), "pr-owner-request-ended", "owner"],
      [done("success", "cancelled", "skipped"), "pr-owner-request-ended", "owner"],
      [{}, "approval-unreadable", "agent"],
    ];
    const runs0 = classifyRuns([], [], null, NOW);
    for (const [j, kind, who] of cases) {
      const prs = withApprovalState([owner], { 9: H }, [ended], j, NOW);
      expect(prs[0]).toMatchObject({ kind, who });
      expect(prs[0].url).toBeUndefined();
      const text = render({ runs: runs0, openPrs: 1, activeTasks: 0, policy: null, summary: summarize({ runs: runs0, prs, tasks: { findings: [], owner: [] } }) });
      expect(text).not.toContain("소유자 승인(지금 승인 가능");
    }
    // an in-progress review is pending, not approvable
    expect(withApprovalState([owner], { 9: H }, [run()], { 1: [{ name: "review", status: "in_progress", conclusion: null }, { name: "approve", status: "queued", conclusion: null }] }, NOW)[0]).toMatchObject({ kind: "pr-owner-pending", who: "none" });
  });

  it("an unreadable policy status is the agent's, not an owner action", () => {
    const runs = classifyRuns([], [], null, NOW);
    expect(summarize({ runs, tasks: { findings: [], owner: [] }, policy: { state: "unknown", tip: "", error: "x" } }).items[0]).toMatchObject({ kind: "policy-unreadable", who: "agent" });
  });

  it("Preview lag from merge commits when compare is refused; unknown when a commit is not a PR merge", () => {
    const isApp = (f: string) => f.startsWith("src/");
    const commits = [{ sha: "3", message: "Merge pull request #12 from x" }, { sha: "2", message: "Merge pull request #11 from x" }, { sha: "1", message: "Merge pull request #10 from x" }];
    expect(appLagFromMerges(commits, "1", { 12: ["src/a.ts", "docs/x.md"], 11: ["scripts/b.mjs"] }, isApp)).toEqual(["src/a.ts"]);
    expect(appLagFromMerges([{ sha: "3", message: "fix: direct" }, ...commits.slice(1)], "1", {}, isApp)).toBeNull();
    expect(appLagFromMerges(commits, "zz", { 12: [], 11: [], 10: [] }, isApp)).toBeNull();
  });
});
