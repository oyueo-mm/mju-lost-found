// Auto-merge, merge-guard, Dependabot cleanup and automatic Preview decisions (docs/operations/AUTO-MERGE.md).
// Pure functions only: no network, no gh.
import { describe, expect, it } from "vitest";
import { evaluate } from "./merge-readiness.mjs";
import { guardDecision, ownerMergeReasons, automationArmed, stalledAutoMerge, dependentPrs, sameGuardStatus } from "./merge-guard.mjs";
import { enableCandidates } from "./merge-watch.mjs";
import { findVerification, parseVerification } from "./verification.mjs";
import { judge, parseBump, compareVersions, actionPins } from "./dependabot-cleanup.mjs";
import { decide, isAppChange } from "./auto-preview.mjs";
import { classifyRisk } from "./pr-risk.mjs";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, normalize } from "node:path";

const SHA = "a".repeat(40);
const SHA2 = "b".repeat(40);
const file = (filename: string, patch = "+x", status = "modified") => ({ filename, patch, status });
const pr = (over: Record<string, unknown> = {}) => ({ number: 11, state: "open", draft: false, mergeable: true, mergeable_state: "clean", head: { sha: SHA }, base: { ref: "vercel" }, labels: [], changed_files: 1, user: { login: "oyueo-mm" }, ...over });
const green = [{ name: "verify", status: "completed", conclusion: "success", started_at: "2026-12-08T00:00:00Z", completed_at: "2026-12-08T00:03:00Z" }];
const running = [{ name: "verify", status: "in_progress", conclusion: null, started_at: "2026-12-08T00:00:00Z" }];
const record = (risk: string, sha = SHA, who = "OWNER") => ({ author_association: who, created_at: "2026-12-08T00:05:00Z", body: `MJU-FIND-VERIFY sha=${sha} risk=${risk} result=pass blockers=0 scope=x` });
const decideFor = (files: ReturnType<typeof file>[], { checkRuns = green as unknown[], comments = [] as unknown[], over = {} as Record<string, unknown> } = {}) => {
  const p = pr(over);
  return guardDecision(evaluate({ pr: p, files, checkRuns, comments }), { author: (p.user as { login: string }).login, files });
};

describe("verification record (owner only, free-text scope)", () => {
  it("accepts a scope with spaces and parentheses as the last field", () => {
    const v = parseVerification(`MJU-FIND-VERIFY sha=${SHA} risk=high result=pass blockers=0 scope=env-setup.sh+docs (static review, CI 미재실행)`);
    expect(v).toMatchObject({ sha: SHA, risk: "high", result: "pass", blockers: 0, scope: "env-setup.sh+docs (static review, CI 미재실행)" });
  });
  it("still rejects free text before scope", () => {
    expect(parseVerification(`MJU-FIND-VERIFY sha=${SHA} risk=high looks good result=pass blockers=0`)).toBeNull();
  });
  it("collaborator records never count", () => {
    expect(findVerification([record("high", SHA, "COLLABORATOR")], SHA).current).toBeNull();
    expect(findVerification([record("high", SHA, "OWNER")], SHA).current).not.toBeNull();
  });
});

describe("merge-guard decision", () => {
  it("low risk, CI green: success and eligible", () => {
    const d = decideFor([file("docs/x.md")]);
    expect(d).toMatchObject({ state: "success", autoEligible: true, owner: [] });
  });
  it("CI not finished on this head: pending and NOT eligible (auto-merge only after CI success)", () => {
    expect(decideFor([file("docs/x.md")], { checkRuns: running })).toMatchObject({ state: "pending", autoEligible: false });
    expect(decideFor([file("docs/x.md")], { checkRuns: [] })).toMatchObject({ state: "pending", autoEligible: false });
  });
  it("GitHub still computing mergeability does not block enabling", () => {
    expect(decideFor([file("docs/x.md")], { over: { mergeable: null, mergeable_state: "unknown" } })).toMatchObject({ state: "pending", autoEligible: true });
  });
  it("unread comments (a later fail record could be missing): never success", () => {
    const files = [file("src/components/A.tsx")];
    const r = evaluate({ pr: pr(), files, checkRuns: green, comments: [record("medium")], commentsComplete: false });
    expect(r.waiting.map((w: { code: string }) => w.code)).toEqual(["verification-unreadable"]);
    expect(guardDecision(r, { author: "oyueo-mm", files })).toMatchObject({ state: "pending", autoEligible: false });
  });
  it("task-record approvals and agent directive documents", () => {
    expect(classifyRisk([file("docs/tasks/X.json", '+  "checkpoint": "y"')]).risk).toBe("medium");
    expect(classifyRisk([file("docs/operations/handover.md")]).risk).toBe("medium");
    expect(classifyRisk([file("docs/PROJECT_CONTEXT.md")]).risk).toBe("medium");
    expect(classifyRisk([file("docs/operations/model-registry.json")]).risk).toBe("medium");
    expect(classifyRisk([file("docs/ROADMAP.md")]).risk).toBe("low");
    const approvals = [file("docs/tasks/X.json", '+    { "item": "Production 배포", "state": "approved", "basis": "x" }')];
    expect(decideFor(approvals, { comments: [record("medium")] })).toMatchObject({ state: "pending", autoEligible: false });
    expect(decideFor(approvals, { comments: [record("medium")] }).owner[0]).toMatch(/^approvals:/);
    expect(decideFor([file("docs/tasks/X.json", '+  "checkpoint": "y"')], { comments: [record("medium")] }).autoEligible).toBe(true);
    expect(decideFor([{ filename: "docs/tasks/X.json", status: "modified" } as never], { comments: [record("high")] }).autoEligible).toBe(false);
  });
  it("medium without a record for this head: pending, not eligible", () => {
    const files = [file("src/components/A.tsx")];
    expect(decideFor(files)).toMatchObject({ state: "pending", autoEligible: false });
    expect(decideFor(files, { comments: [record("medium", SHA2)] })).toMatchObject({ state: "pending", autoEligible: false });
    expect(decideFor(files, { comments: [record("medium", SHA, "COLLABORATOR")] })).toMatchObject({ state: "pending", autoEligible: false });
    expect(decideFor(files, { comments: [record("medium")] })).toMatchObject({ state: "success", autoEligible: true });
  });
  it("high risk never succeeds, even verified: owner merge", () => {
    const d = decideFor([file(".github/workflows/ci.yml")], { comments: [record("high")] });
    expect(d.state).toBe("pending");
    expect(d.autoEligible).toBe(false);
    expect(d.owner).toContain("high");
  });
  it("policy files and other authors need the owner", () => {
    expect(ownerMergeReasons({ risk: "low" } as never, { author: "oyueo-mm", files: [file("docs/CI_CD.md")] })[0]).toMatch(/^policy:/);
    expect(ownerMergeReasons({ risk: "medium" } as never, { author: "oyueo-mm", files: [file("AGENTS.md")] })).toEqual(["policy:AGENTS.md"]);
    expect(ownerMergeReasons({ risk: "low" } as never, { author: "oyueo-mm", files: [{ filename: "docs/b.md", previous_filename: "docs/operations/DELIVERY-POLICY.md" }] })[0]).toMatch(/^policy:/);
    expect(decideFor([file("docs/x.md")], { over: { user: { login: "unttle" } } })).toMatchObject({ state: "pending", autoEligible: false });
    expect(decideFor([file("docs/x.md")], { over: { user: { login: "dependabot[bot]" } } }).autoEligible).toBe(false);
  });
  it("blockers fail: conflict, failed CI, hold label, draft", () => {
    expect(decideFor([file("docs/x.md")], { over: { mergeable: false, mergeable_state: "dirty" } }).state).toBe("failure");
    expect(decideFor([file("docs/x.md")], { checkRuns: [{ ...green[0], conclusion: "failure" }] }).state).toBe("failure");
    expect(decideFor([file("docs/x.md")], { over: { labels: [{ name: "hold" }] } }).state).toBe("failure");
    expect(decideFor([file("docs/x.md")], { over: { draft: true } }).autoEligible).toBe(false);
  });
  it("description names the head and fits a commit status", () => {
    const d = decideFor([file("docs/x.md")]);
    expect(d.description).toContain(SHA.slice(0, 7));
  });
  it("enable candidates skip PRs already on and PRs needing the owner", () => {
    const g = (autoEligible: boolean) => ({ autoEligible, owner: [] });
    expect(enableCandidates([{ number: 1, guard: g(true), autoMerge: false }, { number: 2, guard: g(true), autoMerge: true }, { number: 3, guard: g(false), autoMerge: false }])).toEqual([1]);
  });
});

describe("stalled auto-merge re-check (scheduled merge-guard)", () => {
  const now = Date.parse("2026-12-16T06:30:00Z");
  const pr = (number: number, extra: object = {}) => ({
    number, state: "open", draft: false, base: { ref: "vercel" }, auto_merge: { merge_method: "merge" }, updated_at: "2026-12-15T22:48:16Z", ...extra,
  });
  it("picks only open, non-draft vercel PRs with auto-merge on that have been quiet for 20 minutes", () => {
    expect(stalledAutoMerge([
      pr(77),
      pr(1, { auto_merge: null }),
      pr(2, { draft: true }),
      pr(3, { base: { ref: "main" } }),
      pr(4, { state: "closed" }),
      pr(5, { updated_at: "2026-12-16T06:20:00Z" }),
      pr(6, { updated_at: "2026-12-16T06:10:00Z" }),
    ], now)).toEqual([77, 6]);
  });
  it("nothing for an empty or missing list, or an unreadable time", () => {
    expect(stalledAutoMerge([], now)).toEqual([]);
    expect(stalledAutoMerge(null as unknown as [], now)).toEqual([]);
    expect(stalledAutoMerge([pr(7, { updated_at: undefined })], now)).toEqual([]);
  });
});

describe("dependent PR re-check after a prerequisite merges (merge-guard --dependents)", () => {
  const now = Date.parse("2026-12-16T06:30:00Z");
  const pr = (number: number, body: string | null, extra: object = {}) => ({
    number, body, state: "open", draft: false, base: { ref: "vercel" }, auto_merge: null, updated_at: "2026-12-16T05:00:00Z", ...extra,
  });
  it("on a vercel push: every open, non-draft vercel PR that names a prerequisite, auto-merge on or off", () => {
    expect(dependentPrs([
      pr(105, "변경\n\nDepends-on: #104"),
      pr(115, "Depends-on: #113", { auto_merge: { merge_method: "merge" } }),
      pr(1, "no prerequisite"),
      pr(2, null),
      pr(3, "Depends-on: #3"),
      pr(4, "Depends-on: #104", { draft: true }),
      pr(5, "Depends-on: #104", { base: { ref: "main" } }),
      pr(6, "Depends-on: #104", { state: "closed" }),
      pr(7, "선행 PR: #104"),
    ])).toEqual([105, 115, 7]);
  });
  it("scheduled: only those quiet for 20 minutes", () => {
    expect(dependentPrs([
      pr(105, "Depends-on: #104"),
      pr(8, "Depends-on: #104", { updated_at: "2026-12-16T06:20:00Z" }),
      pr(9, "Depends-on: #104", { updated_at: undefined }),
    ], now)).toEqual([105]);
    expect(dependentPrs(null as unknown as [], now)).toEqual([]);
  });
});

describe("automation is armed only after the owner's permission change", () => {
  const fake = (meta: object, rulesets: object[], detail: Record<number, object>) => async (path: string) => {
    if (path.endsWith("/rulesets?includes_parents=false")) return rulesets;
    const m = /rulesets\/(\d+)$/.exec(path);
    if (m) return detail[Number(m[1])];
    return meta;
  };
  const vercelRules = (contexts: string[]) => ({ conditions: { ref_name: { include: ["refs/heads/vercel"] } }, rules: [{ type: "required_status_checks", parameters: { required_status_checks: contexts.map((context) => ({ context })) } }] });
  it("today (auto-merge off, no merge-guard check): not armed", async () => {
    const r = await automationArmed("oyueo-mm/mju-lost-found", fake({ allow_auto_merge: false }, [{ id: 1, target: "branch", enforcement: "active" }], { 1: vercelRules(["verify"]) }));
    expect(r.armed).toBe(false);
    expect(r.reasons).toHaveLength(2);
  });
  it("after the change: armed", async () => {
    const r = await automationArmed("oyueo-mm/mju-lost-found", fake({ allow_auto_merge: true }, [{ id: 1, target: "branch", enforcement: "active" }], { 1: vercelRules(["verify", "merge-guard"]) }));
    expect(r).toEqual({ armed: true, reasons: [] });
  });
  it("a merge-guard check in an evaluate-only ruleset does not count", async () => {
    const r = await automationArmed("oyueo-mm/mju-lost-found", fake({ allow_auto_merge: true }, [{ id: 1, target: "branch", enforcement: "evaluate" }], { 1: vercelRules(["verify", "merge-guard"]) }));
    expect(r.armed).toBe(false);
  });
});

describe("Dependabot cleanup", () => {
  const dep = (title: string, ref = "dependabot/github_actions/actions/checkout-7.0.1") => ({ number: 4, title, user: { login: "dependabot[bot]" }, head: { ref } });
  const wf = ["- uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1\n- uses: actions/setup-node@49933ea5288caeca8642d1e84afbd3f7d6820020 # v4.4.0"];
  it("parses Dependabot titles and compares versions", () => {
    expect(parseBump("chore(deps): bump actions/checkout from 4.4.0 to 7.0.1")).toEqual({ dep: "actions/checkout", from: "4.4.0", to: "7.0.1" });
    expect(compareVersions("7.0.1", "7.0.1")).toBe(0);
    expect(compareVersions("7.2.0", "7.10.0")).toBe(-1);
    expect(compareVersions("7", "6.1.0")).toBe(1);
    expect(compareVersions("v7", "7")).toBeNull();
    expect(actionPins(wf, "actions/checkout")).toEqual([{ ref: "3d3c42e5aac5ba805825da76410c181273ba90b1", version: "7.0.1" }]);
  });
  it("closes only what vercel already has", () => {
    expect(judge(dep("chore(deps): bump actions/checkout from 4.4.0 to 7.0.1"), wf).action).toBe("close");
    expect(judge(dep("chore(deps): bump actions/setup-node from 4.4.0 to 7.2.0", "dependabot/github_actions/actions/setup-node-7.2.0"), wf).action).toBe("keep");
    expect(judge(dep("chore(deps): bump actions/cache from 4.3.0 to 6.1.0", "dependabot/github_actions/actions/cache-6.1.0"), wf).action).toBe("close");
  });
  it("reads quoted uses", () => {
    expect(judge(dep("chore(deps): bump actions/checkout from 4.4.0 to 7.0.1"), [`- uses: "actions/checkout@${"c".repeat(40)}" # v7.0.1`]).action).toBe("close");
    expect(judge(dep("chore(deps): bump actions/checkout from 4.4.0 to 7.0.1"), [`- uses: 'actions/checkout@${"c".repeat(40)}' # v4.4.0`]).action).toBe("keep");
  });
  it("keeps anything unclear", () => {
    expect(judge({ ...dep("chore(deps): bump actions/checkout from 4.4.0 to 7.0.1"), user: { login: "oyueo-mm" } }, wf).action).toBe("keep");
    expect(judge(dep("chore(deps): bump the github-actions group with 3 updates"), wf).action).toBe("keep");
    expect(judge(dep("chore(deps): bump next from 16.0.0 to 16.1.0", "dependabot/npm_and_yarn/next-16.1.0"), wf).action).toBe("keep");
    expect(judge(dep("chore(deps): bump actions/checkout from 4.4.0 to 7.0.1"), ["- uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1"]).action).toBe("keep");
  });
});

describe("automatic Preview", () => {
  it("app paths vs docs/tests/CI tooling", () => {
    expect(isAppChange("src/app/page.tsx")).toBe(true);
    expect(isAppChange("prisma/schema.prisma")).toBe(true);
    expect(isAppChange("package-lock.json")).toBe(true);
    expect(isAppChange("public/logo.svg")).toBe(true);
    expect(isAppChange("docs/ROADMAP.md")).toBe(false);
    expect(isAppChange("src/lib/x.test.ts")).toBe(false);
    expect(isAppChange(".github/workflows/ci.yml")).toBe(false);
    expect(isAppChange("scripts/ci/merge-guard.mjs")).toBe(false);
  });
  it("deploys on app change under the cap, skips otherwise", () => {
    expect(decide({ files: [file("docs/a.md"), file("src/app/page.tsx")], recentRuns: 0 }).deploy).toBe(true);
    expect(decide({ files: [file("docs/a.md")], recentRuns: 0 }).deploy).toBe(false);
    expect(decide({ files: [], recentRuns: 0 }).deploy).toBe(false);
    expect(decide({ files: [file("src/app/page.tsx")], recentRuns: 3 }).deploy).toBe(false);
    expect(decide({ files: null, recentRuns: 0 }).deploy).toBe(true);
    expect(decide({ files: [{ filename: "docs/x.md", previous_filename: "src/app/x.tsx" }], recentRuns: 0 }).deploy).toBe(true);
  });
});

describe("pr-risk: files the deploy job runs with the token", () => {
  it.each([".vercelignore", ".npmrc", "certs/supabase-prod-ca-2021.crt", "src/lib/devstats/vercelDeployment.mjs",
    "scripts/node_modules/pg/index.js", "node_modules/x/index.js", "scripts/node_modules", "npm-shrinkwrap.json", "scripts/package.json", "src/lib/package.json", "src/node_modules/jiti/lib/index.cjs",
    ".env", ".env.preview.local", "scripts/.env", "vercel.ts", "vercel.mjs", "vercel.toml"])("%s is high", (p) => {
    expect(classifyRisk([file(p)]).risk).toBe("high");
  });
  it("every local module the deploy tools import (transitively) is high", () => {
    const seen = new Set<string>();
    const queue = readdirSync("scripts/deployments").filter((f) => /\.m?js$/.test(f)).map((f) => join("scripts/deployments", f));
    while (queue.length) {
      const f = queue.shift()!;
      if (seen.has(f) || !existsSync(f)) continue;
      seen.add(f);
      const text = readFileSync(f, "utf8");
      for (const m of text.matchAll(/(?:from\s*|import\s*\(\s*)["'](\.{1,2}\/[^"']+)["']/g)) queue.push(normalize(join(dirname(f), m[1])));
    }
    const low = [...seen].filter((f) => classifyRisk([file(f)]).risk !== "high");
    expect(seen.size).toBeGreaterThan(3);
    expect(low).toEqual([]);
  });
});

describe("task-record approvals: base/head JSON comparison", async () => {
  const { approvalChange } = await import("./merge-guard.mjs");
  const rec = (approvals: unknown) => JSON.stringify({ id: "X", approvals, checkpoint: "c" });
  const pending = [{ item: "PR 병합", state: "pending" }];
  it("untouched approvals pass even when other fields change", () => {
    expect(approvalChange("docs/tasks/X.json", rec(pending), JSON.stringify({ id: "X", approvals: pending, checkpoint: "other" }))).toBeNull();
    expect(approvalChange("docs/tasks/X.json", rec([{ state: "pending", item: "PR 병합" }]), rec(pending))).toBeNull(); // key order only
  });
  it("any partial edit is a change", () => {
    expect(approvalChange("docs/tasks/X.json", rec(pending), rec([{ item: "PR 병합", state: "approved" }]))).toMatch(/^approvals-changed:/);
    expect(approvalChange("docs/tasks/X.json", rec(pending), rec([{ item: "PR 병합 ", state: "pending" }]))).toMatch(/^approvals-changed:/);
    expect(approvalChange("docs/tasks/X.json", rec(pending), rec([...pending, { item: "배포", state: "pending" }]))).toMatch(/^approvals-changed:/);
    expect(approvalChange("docs/tasks/X.json", rec([...pending, { item: "b", state: "pending" }]), rec([{ item: "b", state: "pending" }, ...pending]))).toMatch(/^approvals-changed:/);
    expect(approvalChange("docs/tasks/X.json", rec(pending), JSON.stringify({ id: "X" }))).toMatch(/^approvals-changed:/);
  });
  it("new records may only carry approvals that grant nothing", () => {
    expect(approvalChange("docs/tasks/N.json", null, rec(pending))).toBeNull();
    expect(approvalChange("docs/tasks/N.json", null, rec([{ item: "a", state: "not_needed" }]))).toBeNull();
    expect(approvalChange("docs/tasks/N.json", null, rec([{ item: "a", state: "approved", basis: "x" }]))).toMatch(/^approvals-granted:/);
    expect(approvalChange("docs/tasks/N.json", null, rec([{ item: "a", state: "pending", basis: "owner said ok" }]))).toMatch(/^approvals-granted:/);
  });
  it("removal and unreadable JSON are changes (fail-closed)", () => {
    expect(approvalChange("docs/tasks/X.json", rec(pending), null)).toMatch(/^approvals-removed:/);
    expect(approvalChange("docs/tasks/X.json", rec([]), null)).toBeNull();
    expect(approvalChange("docs/tasks/X.json", rec(pending), "{not json")).toMatch(/^approvals-unreadable:/);
  });
  it("loaded approval changes make the PR owner-merge", () => {
    const files = [file("docs/tasks/X.json", '+  "checkpoint": "y"')];
    const d = decideFor(files, { comments: [record("medium")] });
    expect(d.autoEligible).toBe(true);
    const p = pr();
    const r = evaluate({ pr: p, files, checkRuns: green, comments: [record("medium")] });
    expect(guardDecision(r, { author: "oyueo-mm", files, approvals: ["approvals-changed:docs/tasks/X.json"] })).toMatchObject({ state: "pending", autoEligible: false });
    expect(guardDecision(r, { author: "oyueo-mm", files, approvals: [] }).autoEligible).toBe(true);
  });
});

describe("owner setup script (pure parts)", async () => {
  const s = await import("../../.github/tools/setup/delivery-setup.mjs");
  const current = {
    id: 28936456, name: "vercel: PR + CI 필수", target: "branch", enforcement: "active",
    conditions: { ref_name: { include: ["refs/heads/vercel"], exclude: [] } },
    bypass_actors: [{ actor_id: 5, actor_type: "RepositoryRole", bypass_mode: "pull_request" }],
    rules: [{ type: "deletion" }, { type: "non_fast_forward" },
      { type: "pull_request", parameters: { allowed_merge_methods: ["merge", "squash"], dismiss_stale_reviews_on_push: true, require_code_owner_review: true, require_extra_approval_for_unattributed_changes: true, require_last_push_approval: true, required_approving_review_count: 1, required_review_thread_resolution: false, required_reviewers: [] } },
      { type: "required_status_checks", parameters: { do_not_enforce_on_create: false, required_status_checks: [{ context: "verify", integration_id: 15368 }], strict_required_status_checks_policy: false } }],
  };
  it("changes only reviews and required checks of the vercel ruleset", () => {
    const next = s.nextVercelRuleset(current);
    expect(s.checkVercelRuleset(next)).toEqual([]);
    expect(s.checkVercelRuleset(current).length).toBeGreaterThan(0);
    expect(s.checkVercelBefore(current)).toEqual([]);
    expect(next.bypass_actors).toEqual(current.bypass_actors);
    expect(next.rules.filter((r: { type: string }) => ["deletion", "non_fast_forward"].includes(r.type))).toHaveLength(2);
    const prRule = next.rules.find((r: { type: string }) => r.type === "pull_request");
    expect(prRule.parameters).toMatchObject({ allowed_merge_methods: ["merge", "squash"], dismiss_stale_reviews_on_push: true, required_approving_review_count: 0, require_code_owner_review: false, require_last_push_approval: false });
    expect(current.rules[2].parameters?.required_approving_review_count).toBe(1); // input not mutated
  });
  it("refuses an unexpected vercel ruleset shape", () => {
    const widened = { ...current, bypass_actors: [{ actor_id: 5, actor_type: "RepositoryRole", bypass_mode: "always" }] };
    expect(s.checkVercelBefore(widened).length).toBe(1);
    expect(s.checkVercelBefore({ ...current, rules: current.rules.filter((r) => r.type !== "non_fast_forward") }).length).toBe(1);
  });
  it("lock rulesets: every branch but vercel, every tag, admin (+Dependabot) bypass only", () => {
    const b = s.branchLockRuleset(29110);
    expect(s.checkLock(b, "branch")).toEqual([]);
    expect(b.conditions.ref_name).toEqual({ include: ["~ALL"], exclude: ["refs/heads/vercel"] });
    expect(b.bypass_actors.map((a: { actor_type: string }) => a.actor_type)).toEqual(["RepositoryRole", "Integration"]);
    expect(s.checkLock(s.tagLockRuleset(), "tag")).toEqual([]);
    expect(s.checkLock({ ...b, conditions: { ref_name: { include: ["~ALL"], exclude: ["refs/heads/main"] } } }, "branch")).not.toEqual([]);
    expect(s.checkLock({ ...b, bypass_actors: [...b.bypass_actors, { actor_id: 2, actor_type: "RepositoryRole", bypass_mode: "always" }] }, "branch")).not.toEqual([]);
    expect(s.checkLock(null, "tag")).toEqual(["missing"]);
  });
  it("resume: a fully applied setup has no pending step, so nothing is re-applied", () => {
    const applied = {
      repo: { allow_auto_merge: true },
      variables: { MJU_MERGE_GUARD: "on", MJU_DEPENDABOT_CLEANUP: "on" },
      rulesets: [{ ...s.branchLockRuleset(29110), id: 1 }, { ...s.tagLockRuleset(), id: 2 }, { ...s.nextVercelRuleset(current), id: 28936456 }],
    };
    expect(s.pendingSetupSteps(applied)).toEqual([]);
    expect(s.pendingSetupSteps({ ...applied, repo: { allow_auto_merge: false } })).toEqual(["auto-merge"]);
    expect(s.pendingSetupSteps({ ...applied, rulesets: [current], variables: {} })).toEqual(["branch-lock", "tag-lock", "var-MJU_MERGE_GUARD", "var-MJU_DEPENDABOT_CLEANUP", "vercel-ruleset"]);
  });
});

describe("merge-guard runtime: what it writes, where, and when (threat checks)", async () => {
  const { guardOne } = await import("./merge-guard.mjs");
  const REPO = "oyueo-mm/mju-lost-found";
  const setup = (over: Record<string, unknown> = {}, { files = [file("docs/x.md")], checkRuns = green as unknown[], comments = [] as unknown[] } = {}) => {
    const calls: string[] = [];
    let current = pr({ head: { sha: SHA, repo: { full_name: REPO } }, node_id: "PR_x", auto_merge: null, ...over });
    const loadPr = async () => ({ pr: current, files, checkRuns, comments, commentsComplete: true, inherited: null });
    const write = {
      postGuardStatus: (_r: string, sha: string, s: { state: string }) => calls.push(`status ${sha.slice(0, 1)} ${s.state}`),
      disableAutoMerge: () => calls.push("disable"),
    };
    return { calls, loadPr, write, move: (sha: string) => { current = { ...current, head: { ...current.head, sha } }; } };
  };
  const run = (t: ReturnType<typeof setup>, apply = true) => guardOne(REPO, 11, { apply, loadPr: t.loadPr, ghGetAsync: async () => { throw new Error("no network"); }, write: t.write, retryDelayMs: 0 });

  it("dry run writes nothing", async () => {
    const t = setup();
    await run(t, false);
    expect(t.calls).toEqual([]);
  });
  it("dependent re-checks skip an unchanged status (1,000 statuses per commit) but post a changed one", async () => {
    const t = setup();
    const posted: { state: string; description: string }[] = [];
    await guardOne(REPO, 11, { apply: true, loadPr: t.loadPr, ghGetAsync: async () => [], retryDelayMs: 0, write: { ...t.write, postGuardStatus: (_r: string, _s: string, s: { state: string; description: string }) => posted.push(s) } });
    const cur = { context: "merge-guard", state: posted[0].state, description: posted[0].description, creator: { login: "github-actions[bot]" } };
    const quiet = (statuses: unknown[]) => guardOne(REPO, 11, { apply: true, loadPr: t.loadPr, ghGetAsync: async () => statuses, write: t.write, retryDelayMs: 0, skipUnchanged: true });
    expect(await quiet([cur, { context: "merge-guard", state: "pending", description: "older" }])).toMatch(/unchanged, not re-posted/);
    expect(t.calls).toEqual([]);
    await quiet([{ ...cur, state: "pending" }]);
    await quiet([{ ...cur, context: "other" }]);
    await quiet([{ ...cur, creator: { login: "someone" } }]); // another writer's status is overwritten
    await guardOne(REPO, 11, { apply: true, loadPr: t.loadPr, ghGetAsync: async () => { throw new Error("502"); }, write: t.write, retryDelayMs: 0, skipUnchanged: true });
    expect(t.calls).toEqual(["status a success", "status a success", "status a success", "status a success"]);
    expect(sameGuardStatus(null as unknown as [], cur)).toBe(false);
  });
  it("fork PRs are never written to (required status stays missing)", async () => {
    const t = setup({ head: { sha: SHA, repo: { full_name: "someone/fork" } } });
    expect(await run(t)).toMatch(/fork PR/);
    expect(t.calls).toEqual([]);
  });
  it("the status goes to the head it evaluated, never to a newer one", async () => {
    const t = setup();
    await run(t);
    expect(t.calls).toEqual(["status a success"]);
    t.move(SHA2); // a push after evaluation: the new head has no status until its own run (fail-closed)
    expect(t.calls.some((c) => c.startsWith("status b"))).toBe(false);
  });
  it("auto-merge on + new head without CI result: pending and auto-merge switched off", async () => {
    const t = setup({ auto_merge: { merge_method: "merge" } }, { checkRuns: running });
    await run(t);
    expect(t.calls).toEqual(["status a pending", "disable"]);
  });
  it("auto-merge on + high risk: pending and switched off", async () => {
    const t = setup({ auto_merge: { merge_method: "merge" } }, { files: [file(".github/workflows/x.yml")], comments: [record("high")] });
    await run(t);
    expect(t.calls).toEqual(["status a pending", "disable"]);
  });
  it("unreadable task-record approvals (API error) are owner-merge, not success", async () => {
    const t = setup({ base: { ref: "vercel", sha: SHA2 } }, { files: [file("docs/tasks/X.json", '+  "checkpoint": "y"')], comments: [record("medium")] });
    await run(t);
    expect(t.calls).toEqual(["status a pending"]);
  });
});
