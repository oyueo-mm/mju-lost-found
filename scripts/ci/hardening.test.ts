// Merge hardening (docs/operations/HARDENING.md, owner decision D of 2026-12-17): pure helpers, owner approval inputs,
// integrity watch. No network, no GitHub.
import { describe, expect, it } from "vitest";
import {
  appGuardStatus, appStatusChanged, approvalRequested, approvalRunName, awaitsOwnerOnly, frozenState, integrityFindings,
  ownerApprovedRun, rulesProblems, withOwnerApproval,
} from "./hardening.mjs";
import { parseInputs, releaseProblems } from "./owner-approval.mjs";
import { seenFindings, WATCH_BOT } from "./integrity-watch.mjs";

const BOT = "mju-automerge[bot]";
const H = "a".repeat(40), H2 = "b".repeat(40);
const ok = { head: H, blockers: [], waiting: [] };
const ownerPending = { state: "pending", description: "소유자 병합", owner: ["reserved:policy:scripts/ci/x.mjs"], ops: [] };

describe("owner approval record", () => {
  it("counts only the App's record for this exact PR head", () => {
    const rec = (login: string, body: string) => ({ user: { login }, body });
    expect(ownerApprovedRun([rec(BOT, `MJU-FIND-OWNER-APPROVED pr=7 sha=${H} run=42`)], 7, H, BOT)).toBe(42);
    expect(ownerApprovedRun([rec("oyueo-mm", `MJU-FIND-OWNER-APPROVED pr=7 sha=${H} run=42`)], 7, H, BOT)).toBeNull(); // the owner's identity (= any session) cannot write it
    expect(ownerApprovedRun([rec("github-actions[bot]", `MJU-FIND-OWNER-APPROVED pr=7 sha=${H} run=42`)], 7, H, BOT)).toBeNull();
    expect(ownerApprovedRun([rec(BOT, `MJU-FIND-OWNER-APPROVED pr=7 sha=${H2} run=42`)], 7, H, BOT)).toBeNull(); // new head = ask again
    expect(ownerApprovedRun([rec(BOT, `MJU-FIND-OWNER-APPROVED pr=8 sha=${H} run=42`)], 7, H, BOT)).toBeNull();
    expect(ownerApprovedRun([rec(BOT, `x MJU-FIND-OWNER-APPROVED pr=7 sha=${H} run=42`)], 7, H, BOT)).toBeNull(); // marker must start the comment
    expect(ownerApprovedRun([rec(BOT, `MJU-FIND-OWNER-APPROVED pr=7 sha=${H} run=42`)], 7, H, undefined)).toBeNull(); // not configured = nothing trusted
  });

  it("satisfies only owner reasons: anything else still holds the PR", () => {
    expect(awaitsOwnerOnly(ownerPending, ok)).toBe(true);
    expect(awaitsOwnerOnly({ ...ownerPending, ops: ["isolation-off"] }, ok)).toBe(false);
    expect(awaitsOwnerOnly(ownerPending, { ...ok, blockers: ["ci-failed"] })).toBe(false);
    expect(awaitsOwnerOnly(ownerPending, { ...ok, waiting: ["verify-record"] })).toBe(false);
    expect(awaitsOwnerOnly({ ...ownerPending, owner: [] }, ok)).toBe(false);
    expect(awaitsOwnerOnly({ ...ownerPending, state: "failure" }, ok)).toBe(false);
    const g = withOwnerApproval(ownerPending, ok, 42);
    expect(g).toMatchObject({ state: "success", owner: [], ownerApproved: 42, approvedOwner: ownerPending.owner, autoEligible: true });
    expect(withOwnerApproval(ownerPending, ok, null)).toBe(ownerPending);
    expect(withOwnerApproval(ownerPending, { ...ok, blockers: ["x"] }, 42)).toMatchObject({ state: "pending" });
  });

  it("asks once per head (a rejection is not repeated until the PR changes)", () => {
    expect(approvalRunName("merge", 12, H)).toBe("소유자 승인 merge #12@aaaaaaa");
    const runs = [{ display_title: `소유자 승인 merge #12@${H}` }];
    expect(approvalRequested(runs, "merge", 12, H)).toBe(true);
    expect(approvalRequested(runs, "merge", 12, H2)).toBe(false);
    expect(approvalRequested(runs, "merge", 1, H)).toBe(false);
    expect(approvalRequested(runs, "release", 12, H)).toBe(false);
  });

  it("validates the dispatch inputs", () => {
    expect(parseInputs({ INPUT_KIND: "merge", INPUT_PR: "12", INPUT_SHA: H })).toEqual({ kind: "merge", pr: 12, sha: H });
    expect(parseInputs({ INPUT_KIND: "clear", INPUT_PR: "3", INPUT_SHA: "" })).toEqual({ kind: "clear", pr: 3, sha: "" });
    expect(parseInputs({ INPUT_KIND: "merge", INPUT_PR: "12", INPUT_SHA: "abc" }).error).toBe("sha");
    expect(parseInputs({ INPUT_KIND: "merge", INPUT_PR: "1; rm -rf /", INPUT_SHA: H }).error).toMatch(/^pr/);
    expect(parseInputs({ INPUT_KIND: "approve", INPUT_PR: "1", INPUT_SHA: H }).error).toMatch(/^kind/);
  });

  it("release: same repository, base production, unchanged head, verify passed", () => {
    const pr = { state: "open", draft: false, base: { ref: "production" }, head: { sha: H, repo: { full_name: "oyueo-mm/r" } } };
    const v = (conclusion: string, started_at = "2026-12-17T01:00:00Z") => ({ name: "verify", status: "completed", conclusion, started_at });
    expect(releaseProblems(pr, [v("success")], "oyueo-mm/r", H)).toEqual([]);
    expect(releaseProblems(pr, [v("success", "2026-12-17T01:00:00Z"), v("failure", "2026-12-17T02:00:00Z")], "oyueo-mm/r", H)).toEqual(["verify-not-passed"]);
    expect(releaseProblems({ ...pr, base: { ref: "vercel" } }, [v("success")], "oyueo-mm/r", H)).toEqual(["base-vercel"]);
    expect(releaseProblems(pr, [v("success")], "oyueo-mm/r", H2)).toEqual(["head-moved"]);
    expect(releaseProblems({ ...pr, head: { sha: H, repo: { full_name: "x/r" } } }, [v("success")], "oyueo-mm/r", H)).toEqual(["fork"]);
    expect(releaseProblems(pr, [], "oyueo-mm/r", H)).toEqual(["verify-not-passed"]);
  });
});

describe("App-sourced merge-guard", () => {
  it("reads only the App's own status and posts again only on change", () => {
    const st = [
      { context: "merge-guard", state: "success", description: "x", creator: { login: "github-actions[bot]" } },
      { context: "merge-guard", state: "pending", description: "y", creator: { login: BOT } },
    ];
    expect(appGuardStatus(st, BOT)).toMatchObject({ state: "pending" });
    expect(appGuardStatus(st.slice(0, 1), BOT)).toBeNull();
    expect(appStatusChanged(null, { state: "pending", description: "y" })).toBe(true);
    expect(appStatusChanged(st[1], { state: "pending", description: "y" })).toBe(false);
    expect(appStatusChanged(st[1], { state: "success", description: "y" })).toBe(true);
  });

  it("rules in force: PR, verify, merge-guard from the App, no force push, no deletion", () => {
    const rules = [
      { type: "pull_request" }, { type: "non_fast_forward" }, { type: "deletion" },
      { type: "required_status_checks", parameters: { required_status_checks: [{ context: "verify", integration_id: 15368 }, { context: "merge-guard", integration_id: 777 }] } },
    ];
    expect(rulesProblems(rules, "777")).toEqual([]);
    expect(rulesProblems(rules, "778")).toEqual(["merge-guard-source-not-app"]);
    expect(rulesProblems(rules.filter((r) => r.type !== "pull_request"), "777")).toEqual(["pull-request-rule-missing"]);
    expect(rulesProblems(rules.slice(0, 3), "777")).toEqual(["verify-not-required", "merge-guard-not-required"]);
    expect(rulesProblems([], "777")).toEqual(["pull-request-rule-missing", "verify-not-required", "merge-guard-not-required", "force-push-allowed", "deletion-allowed"]);
    expect(rulesProblems(null, "777").length).toBe(5);
  });
});

describe("integrity watch", () => {
  const since = "2026-12-18T00:00:00Z";
  const c = (sha: string, date: string, pr: { number: number; merge_commit_sha: string; merged_by: string } | null) => ({ sha, date, parents: 2, pr });
  it("every commit since the switch is a PR merge commit made by the App", () => {
    const s1 = "1".repeat(40), s2 = "2".repeat(40), s3 = "3".repeat(40), s4 = "4".repeat(40), s0 = "0".repeat(40);
    const commits = [
      c(s1, "2026-12-18T03:00:00Z", { number: 5, merge_commit_sha: s1, merged_by: BOT }),
      c(s2, "2026-12-18T02:00:00Z", { number: 6, merge_commit_sha: s2, merged_by: "oyueo-mm" }), // admin bypass
      c(s3, "2026-12-18T01:00:00Z", null), // direct push
      c(s4, "2026-12-18T00:30:00Z", { number: 7, merge_commit_sha: "f".repeat(40), merged_by: BOT }), // squash/rebase onto vercel
      c(s0, "2026-12-17T23:00:00Z", null), // before the switch
    ];
    expect(integrityFindings("vercel", commits, { botLogin: BOT, since })).toEqual([
      "vercel:222222222222:merged-by-oyueo-mm#6",
      "vercel:333333333333:no-pr",
      "vercel:444444444444:not-merge-commit#7",
    ]);
  });

  it("freeze by anyone counts; only the App's clear lifts it", () => {
    const iss = (comments: { body: string; user: { login: string }; created_at: string }[]) => [{ number: 9, body: "MJU-INTEGRITY freeze key=vercel:abc:no-pr", user: { login: WATCH_BOT }, created_at: "2026-12-18T01:00:00Z", comments }];
    expect(frozenState(iss([]), BOT).frozen).toBe(true);
    expect(frozenState(iss([{ body: "MJU-INTEGRITY clear run=5", user: { login: "oyueo-mm" }, created_at: "2026-12-18T02:00:00Z" }]), BOT).frozen).toBe(true);
    expect(frozenState(iss([{ body: "MJU-INTEGRITY clear run=5", user: { login: BOT }, created_at: "2026-12-18T02:00:00Z" }]), BOT).frozen).toBe(false);
    expect(frozenState(iss([
      { body: "MJU-INTEGRITY clear run=5", user: { login: BOT }, created_at: "2026-12-18T02:00:00Z" },
      { body: "MJU-INTEGRITY freeze key=vercel:def:no-pr", user: { login: "someone" }, created_at: "2026-12-18T03:00:00Z" },
    ]), BOT).frozen).toBe(true);
    expect(frozenState([], BOT).frozen).toBe(false);
  });

  it("a finding is 'already alerted' only by the watch's own record", () => {
    const issues = [{ number: 1, body: "- finding: vercel:abc:no-pr", user: { login: "oyueo-mm" }, comments: [{ body: "MJU-INTEGRITY freeze key=x\n- finding: vercel:def:no-pr", user: { login: WATCH_BOT } }] }];
    const seen = seenFindings(issues);
    expect(seen.has("vercel:def:no-pr")).toBe(true);
    expect(seen.has("vercel:abc:no-pr")).toBe(false);
  });
});
