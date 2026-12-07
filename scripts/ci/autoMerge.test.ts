// Auto-merge, merge-guard, Dependabot cleanup and automatic Preview decisions (docs/operations/AUTO-MERGE.md).
// Pure functions only: no network, no gh.
import { describe, expect, it } from "vitest";
import { evaluate } from "./merge-readiness.mjs";
import { guardDecision, ownerMergeReasons, automationArmed } from "./merge-guard.mjs";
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
  it.each([".vercelignore", ".npmrc", "certs/supabase-prod-ca-2021.crt", "src/lib/devstats/vercelDeployment.mjs"])("%s is high", (p) => {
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
