// Agent status tools ported from YachtLab (docs/operations/TOKEN-EFFICIENCY.md, DELIVERY-POLICY.md).
// Pure functions only: no network, no gh.
import { describe, expect, it } from "vitest";
import { classifyRisk, levelOf } from "./pr-risk.mjs";
import { formatVerification, parseVerification, findVerification, pickInheritable, samePrChange } from "./verification.mjs";
import { evaluate } from "./merge-readiness.mjs";
import { planQueue, primaryCause } from "./merge-queue.mjs";
import { nextStep } from "./merge-watch.mjs";
import { snapshot, diffSnapshots } from "./pr-events.mjs";
import { extractFailures, summarizeChecks, mask } from "./ci-digest.mjs";
import { byModel, implementingModel, prMetrics, summarize, quantile } from "./delivery-metrics.mjs";
import { summarizeTranscript } from "../context/token-usage.mjs";

const SHA = "a".repeat(40);
const SHA2 = "b".repeat(40);
const file = (filename: string, patch = "+x", status = "modified") => ({ filename, patch, status });

describe("pr-risk advisory level L0~L4 (RISK-TIERS.md)", () => {
  const lv = (files: ReturnType<typeof file>[]) => levelOf(files, classifyRisk(files));
  it("maps diffs to levels and never below the gate class", () => {
    expect(lv([file("docs/ROADMAP.md")])).toBe("L0");
    expect(lv([file("src/app/globals.css", "+.a{padding:4px}")])).toBe("L1");
    expect(lv([file("src/components/Card.tsx", "+<div className=\"p-2\" />")])).toBe("L2");
    expect(lv([file("src/lib/thanks/collect.ts", "+const a = 1")])).toBe("L3");
    expect(lv([file("src/lib/auth/auth.ts")])).toBe("L3");
    expect(lv([file("scripts/ci/merge-guard.mjs")])).toBe("L4");
    expect(lv([file("AGENTS.md")])).toBe("L4");
    expect(lv([])).toBe("L4");
  });
  it("a mixed diff takes the highest level", () => {
    expect(lv([file("docs/ROADMAP.md"), file("prisma/schema.prisma")])).toBe("L4");
  });
});

describe("pr-risk (MJU paths)", () => {
  it("docs only are low; a test change gets an independent (medium) verification, a comment-only test change stays low", () => {
    expect(classifyRisk([file("docs/ROADMAP.md")]).risk).toBe("low");
    expect(classifyRisk([file("docs/ROADMAP.md"), file("src/lib/x.test.ts")]).risk).toBe("medium");
    expect(classifyRisk([file("src/lib/x.test.ts", "+  // explains the case")]).risk).toBe("low");
  });
  it("AGENTS.md / CLAUDE.md are never low", () => {
    expect(classifyRisk([file("AGENTS.md")]).risk).toBe("medium");
  });
  it("ordinary UI code is medium", () => {
    expect(classifyRisk([file("src/components/Card.tsx", "+<div className=\"p-2\" role=\"button\" />")]).risk).toBe("medium");
  });
  it.each([
    ".github/workflows/ci.yml", ".claude/settings.json", "prisma/schema.prisma", "prisma/migrations/1/migration.sql",
    "package.json", "vercel.json", "next.config.ts", "src/proxy.ts", "src/lib/auth/auth.ts", "src/lib/permissions/x.ts",
    "src/app/api/admin/users/route.ts", "scripts/deployments/deploy.mjs", "scripts/ci/verify.sh",
  ])("%s is high", (p) => {
    expect(classifyRisk([file(p)]).risk).toBe("high");
  });
  it("sensitive changed lines raise ordinary code to high", () => {
    expect(classifyRisk([file("src/lib/posts/list.ts", "+await prisma.post.deleteMany({})")]).risk).toBe("high");
    expect(classifyRisk([file("src/lib/posts/list.ts", "+const email = user.email")]).risk).toBe("high");
  });
  it("comment-only code change is low; unreadable diff is not", () => {
    expect(classifyRisk([file("src/lib/posts/list.ts", "+// note\n-// old")]).risk).toBe("low");
    expect(classifyRisk([{ filename: "src/lib/posts/list.ts" }]).risk).toBe("medium");
  });
  it("renames are judged by both names (verification blocker 1, PR #5)", () => {
    const ren = (from: string, to: string, patch?: string) => ({ filename: to, previous_filename: from, status: "renamed", ...(patch === undefined ? {} : { patch }) });
    expect(classifyRisk([ren(".github/workflows/ci.yml", "docs/ci.md")]).risk).toBe("high");
    expect(classifyRisk([ren("src/lib/auth/a.ts", "src/lib/x.ts", "+// note")]).risk).toBe("high");
    expect(classifyRisk([ren("src/lib/posts/a.ts", "src/lib/posts/b.ts", "+// note")]).risk).toBe("medium");
    expect(classifyRisk([ren("docs/a.md", "docs/b.md")]).risk).toBe("low");
  });
  it("block-comment delimiters and *-lines are not comment-only (verification blocker 2, PR #5)", () => {
    expect(classifyRisk([file("src/app/api/posts/list.ts", "+/*\n+*/")]).risk).not.toBe("low");
    expect(classifyRisk([file("src/lib/posts/limits.ts", "-  * 100\n+  * 100000")]).risk).not.toBe("low");
    expect(classifyRisk([file("src/lib/posts/limits.ts", "-  if (!ok) throw e;\n+  // if (!ok) throw e;")]).risk).not.toBe("low");
    expect(classifyRisk([file("src/lib/posts/limits.ts", "+/* one-line note */")]).risk).toBe("low");
  });
  it("SVG and CSS that loads remote resources are not low", () => {
    expect(classifyRisk([file("public/icon.svg", "+<svg/>")]).risk).toBe("medium");
    expect(classifyRisk([file("src/app/globals.css", "+@import url(https://x.example/a.css);")]).risk).toBe("medium");
    expect(classifyRisk([file("src/app/globals.css", "+.a { color: red; }")]).risk).toBe("low");
  });
  it("empty list is high", () => {
    expect(classifyRisk([]).risk).toBe("high");
  });
});

describe("MJU-FIND-VERIFY record", () => {
  it("formats and parses the line", () => {
    const line = formatVerification({ sha: SHA, risk: "medium", scope: "검색 UI 경계 조건" });
    expect(line).toBe(`MJU-FIND-VERIFY sha=${SHA} risk=medium result=pass blockers=0 scope=검색_UI_경계_조건`);
    expect(parseVerification(`text\n${line}\nmore`)).toMatchObject({ sha: SHA, risk: "medium", blockers: 0 });
  });
  it("rejects short SHA, other prefixes and bad risk", () => {
    expect(parseVerification("MJU-FIND-VERIFY sha=abc risk=low result=pass blockers=0")).toBeNull();
    expect(parseVerification(`YACHTLAB-VERIFY sha=${SHA} risk=low result=pass blockers=0`)).toBeNull();
    expect(parseVerification(`MJU-FIND-VERIFY sha=${SHA} risk=extreme result=pass blockers=0`)).toBeNull();
    expect(() => formatVerification({ sha: "abc", risk: "low", scope: "x" })).toThrow();
  });
  it("only trusted authors count, only for the exact head", () => {
    const c = (author_association: string, sha: string, at: string) => ({ author_association, created_at: at, body: `MJU-FIND-VERIFY sha=${sha} risk=high result=pass blockers=0 scope=x` });
    const v = findVerification([c("NONE", SHA, "2026-12-08T01:00:00Z"), c("OWNER", SHA2, "2026-12-08T02:00:00Z")], SHA);
    expect(v.current).toBeNull();
    expect(v.stale).toBe(1);
  });
  it("inherits only the newest clean pass, and only with an identical PR diff", () => {
    const pass = { author_association: "OWNER", created_at: "2026-12-08T01:00:00Z", body: `MJU-FIND-VERIFY sha=${SHA2} risk=high result=pass blockers=0 scope=x` };
    const fail = { author_association: "OWNER", created_at: "2026-12-08T02:00:00Z", body: `MJU-FIND-VERIFY sha=${SHA2} risk=high result=fail blockers=1 scope=x` };
    expect(pickInheritable([pass], SHA)?.sha).toBe(SHA2);
    expect(pickInheritable([pass, fail], SHA)).toBeNull();
    const a = [{ filename: "src/a.ts", patch: "@@ -1 +1 @@\n-a\n+b" }];
    const b = [{ filename: "src/a.ts", patch: "@@ -9 +9 @@\n-a\n+b" }];
    expect(samePrChange(a, b)).toBe(true);
    expect(samePrChange(a, [{ filename: "src/a.ts", patch: "@@\n-a\n+c" }])).toBe(false);
    expect(samePrChange(a, b, { complete: false })).toBe(false);
  });
});

const basePr = (over: Record<string, unknown> = {}) => ({ number: 7, state: "open", draft: false, mergeable: true, mergeable_state: "clean", head: { sha: SHA }, base: { ref: "vercel" }, labels: [], changed_files: 1, ...over });
const green = [{ name: "verify", status: "completed", conclusion: "success", started_at: "2026-12-08T00:00:00Z", completed_at: "2026-12-08T00:03:00Z" }];
const verifyComment = (risk = "medium", sha = SHA) => ({ author_association: "OWNER", created_at: "2026-12-08T00:05:00Z", body: `MJU-FIND-VERIFY sha=${sha} risk=${risk} result=pass blockers=0 scope=x` });

describe("merge-readiness (read-only)", () => {
  it("low risk with green verify is ready for the owner's merge", () => {
    const r = evaluate({ pr: basePr(), files: [file("docs/a.md")], checkRuns: green, comments: [] });
    expect(r).toMatchObject({ state: "ready", nextAction: "owner-merge", risk: "low" });
  });
  it("medium needs a record for this head", () => {
    const files = [file("src/components/A.tsx")];
    expect(evaluate({ pr: basePr(), files, checkRuns: green, comments: [] }).waiting.map((w: { code: string }) => w.code)).toEqual(["verification-missing"]);
    expect(evaluate({ pr: basePr(), files, checkRuns: green, comments: [verifyComment("medium", SHA2)] }).waiting.map((w: { code: string }) => w.code)).toEqual(["verification-stale"]);
    expect(evaluate({ pr: basePr(), files, checkRuns: green, comments: [verifyComment("low")] }).waiting.map((w: { code: string }) => w.code)).toEqual(["verification-weaker"]);
    expect(evaluate({ pr: basePr(), files, checkRuns: green, comments: [verifyComment("medium")] }).state).toBe("ready");
  });
  it("an inherited record (proved identical diff) counts", () => {
    const r = evaluate({ pr: basePr(), files: [file("src/components/A.tsx")], checkRuns: green, comments: [verifyComment("medium", SHA2)], inherited: { sha: SHA2, risk: "medium", result: "pass", blockers: 0, scope: "x" } });
    expect(r.state).toBe("ready");
    expect(r.verification.record.inheritedFrom).toBe(SHA2);
  });
  it("blocks wrong base, conflicts, drafts and failed CI", () => {
    const codes = (over: Record<string, unknown>, runs = green) => evaluate({ pr: basePr(over), files: [file("docs/a.md")], checkRuns: runs, comments: [] }).blockers.map((b: { code: string }) => b.code);
    expect(codes({ base: { ref: "main" } })).toContain("wrong-base");
    expect(codes({ mergeable: false, mergeable_state: "dirty" })).toContain("conflict");
    expect(codes({ draft: true })).toContain("draft");
    expect(codes({}, [{ ...green[0], conclusion: "failure" }])).toContain("ci-failed");
  });
  it("truncated file list is treated as high", () => {
    expect(evaluate({ pr: basePr({ changed_files: 5 }), files: [file("docs/a.md")], checkRuns: green, comments: [] }).risk).toBe("high");
  });
});

describe("merge-queue / merge-watch / pr-events", () => {
  const r = (number: number, extra: Record<string, unknown> = {}) => ({ number, title: `pr ${number}`, risk: "low", blockers: [], waiting: [], since: "2026-12-08T00:00:00Z", ...extra });
  it("orders ready PRs docs-first and flags overlapping files", () => {
    const plan = planQueue([r(1, { risk: "medium" }), r(2), r(3, { waiting: [{ code: "verification-missing" }] })], { 1: ["src/a.ts"], 2: ["docs/x.md"], 3: ["src/a.ts"] });
    expect(plan.queue.map((q: { number: number }) => q.number)).toEqual([2, 1]);
    expect(plan.attention[0]).toMatchObject({ number: 3, cause: "verify" });
    expect(plan.overlap.pairs[0]).toMatchObject({ a: 1, b: 3 });
    expect(nextStep(plan)).toMatch(/^#2 owner-merge \(dry run/);
  });
  it("primary cause prefers author fixes over waits", () => {
    expect(primaryCause(r(1, { blockers: [{ code: "ci-failed" }], waiting: [{ code: "verification-missing" }] })).cause).toBe("fix");
  });
  it("pr-events reports only changes, ACT for fix/verify/owner", () => {
    const before = snapshot([r(1, { waiting: [{ code: "ci-running" }] }), r(2)]);
    const after = snapshot([r(1, { blockers: [{ code: "ci-failed" }] })]);
    expect(diffSnapshots(null, before)).toEqual([]);
    expect(diffSnapshots(before, before)).toEqual([]);
    const ev = diffSnapshots(before, after);
    expect(ev.find((e) => e.pr === "1")?.level).toBe("ACT");
    expect(ev.find((e) => e.pr === "2")?.text).toMatch(/closed or merged/);
  });
});

describe("ci-digest", () => {
  it("keeps failure lines, drops passing output, masks credentials", () => {
    const log = [
      "2026-12-08T00:00:00.000Z ok: typecheck (20 s)",
      "2026-12-08T00:00:01.000Z  FAIL  src/lib/a.test.ts > works",
      "AssertionError: expected 1 to be 2",
      "    at Object.<anonymous> (node_modules/x.js:1:1)",
      "Error: connect postgresql://user:pw@db.example:5432/x failed",
      "##[error]Process completed with exit code 1.",
    ].join("\n");
    const lines = extractFailures(log);
    expect(lines).toHaveLength(4);
    expect(lines.join("\n")).not.toContain("user:pw");
    expect(mask("VERCEL_TOKEN=abcdefghijkl123")).toBe("***");
  });
  it("one-line summary when green", () => {
    expect(summarizeChecks([{ name: "verify", status: "completed", conclusion: "success" }])).toBe("checks 1: ok 1, failed 0, running 0");
  });
});

describe("delivery-metrics", () => {
  it("measures a merged PR from GitHub facts", () => {
    const m = prMetrics({
      pr: { number: 1, title: "t", created_at: "2026-12-08T00:00:00Z", merged_at: "2026-12-08T01:00:00Z" },
      checkRuns: green,
      comments: [verifyComment()],
      commits: [{ parents: [{}], commit: { committer: { date: "2026-12-08T00:10:00Z" } } }],
    });
    expect(m).toMatchObject({ openToMerge: 60, ci: 3, greenToMerge: 57, verifyToMerge: 55, verified: true, rework: 1 });
    expect(summarize([m]).merged).toBe(1);
    expect(quantile([1, 2, 3, 4], 0.5)).toBe(2.5);
    expect(m).toMatchObject({ model: null, firstPass: true, blockers: 0 });
  });
  it("groups results by the model named in commit trailers", () => {
    const commit = (name: string, parents = 1) => ({ parents: Array(parents).fill({}), commit: { message: `fix: x\n\nCo-Authored-By: ${name} <noreply@anthropic.com>`, committer: { date: "2026-12-08T00:00:00Z" } } });
    expect(implementingModel([commit("Claude Opus 5.6"), commit("Claude Sonnet 5", 2)])).toBe("Claude Opus 5.6");
    expect(implementingModel([commit("Claude Opus 5.6"), commit("Claude Sonnet 5")])).toBe("혼합");
    expect(implementingModel([commit("Someone Else")])).toBeNull();
    const row = (model: string | null, firstPass: boolean | null, blockers: number | null) => ({ model, firstPass, blockers, rework: 0, openToMerge: 10 });
    expect(byModel([row("A", true, 0), row("A", false, 3), row("A", null, null), row(null, null, null)])).toEqual([
      { model: "A", prs: 3, verified: 2, firstPassShare: 50, blockersPerPr: 1.5, reworkPerPr: 0, openToMergeP50: 10 },
      { model: "미기록", prs: 1, verified: 0, firstPassShare: null, blockersPerPr: null, reworkPerPr: null, openToMergeP50: 10 },
    ]);
  });
});

describe("token-usage", () => {
  it("dedupes calls by request id and counts repeated identical tool calls", () => {
    const msg = (req: string, input: object) => JSON.stringify({ type: "assistant", requestId: req, timestamp: "2026-12-08T00:00:00Z", message: { model: "m", usage: { input_tokens: 10, cache_read_input_tokens: 90, output_tokens: 5 }, content: [{ type: "tool_use", id: req + "t", name: "Bash", input }] } });
    const text = [msg("r1", { c: "gh api x" }), msg("r1", { c: "gh api x" }), msg("r2", { c: "gh api x" }), msg("r3", { c: "gh api x" })].join("\n");
    const s = summarizeTranscript(text, "s");
    expect(s.calls).toBe(3);
    expect(s.cacheRead).toBe(270);
    expect(s.repeatedCalls).toBe(3);
    expect(s.avgContext).toBe(100);
  });
});
