// Merge hardening (docs/operations/HARDENING.md, owner decision D of 2026-12-17): pure helpers, owner approval inputs,
// integrity watch. No network, no GitHub.
import { describe, expect, it } from "vitest";
import {
  appGuardStatus, appStatusChanged, approvalRequested, approvalRunName, approvedRelease, awaitsOwnerOnly, clearRequestedSince, freezeUnchanged, frozenState,
  integrityFindings, ownerApprovedRun, ownerOnlyGap, recheckableFreeze, RELEASE_APPROVED, releaseApprovalSha, rulesProblems, withOwnerApproval,
} from "./hardening.mjs";
import { freezeDisproved } from "./merge-executor.mjs";
import { parseInputs, releaseApprovedRecord, releaseProblems } from "./owner-approval.mjs";
import { ANCHORS, HOLD_MAX_MS, loadBranch, loadRelease, LookupError, resolvePr, seenFindings, WATCH_BOT } from "./integrity-watch.mjs";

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
    // the reason a request is not made, logged by the executor and reported by ops-brief (#157)
    expect(ownerOnlyGap(ownerPending, ok)).toEqual([]);
    expect(ownerOnlyGap({ ...ownerPending, owner: [] }, ok)).toEqual([]);
    expect(ownerOnlyGap({ ...ownerPending, state: "failure", ops: ["ops:security-missing"] }, { blockers: [{ code: "ci-failed" }], waiting: ["verify-record"] }))
      .toEqual(["state:failure", "ops:security-missing", "blocker:ci-failed", "waiting:verify-record"]);
    for (const [gd, rd] of [[ownerPending, ok], [{ ...ownerPending, ops: ["x"] }, ok], [ownerPending, { ...ok, waiting: ["w"] }], [{ ...ownerPending, state: "success" }, ok]] as const)
      expect(awaitsOwnerOnly(gd, rd)).toBe(ownerOnlyGap(gd, rd).length === 0);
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

  it("an owner's production merge counts only when it is exactly the release the owner approved (2026-12-23 #162)", () => {
    const M = "m".repeat(40).replace(/m/g, "9"), P0 = "8".repeat(40), H = "7".repeat(40), T = "t".repeat(40).replace(/t/g, "6");
    const pr = { number: 162, merge_commit_sha: M, merged_by: "oyueo-mm", head_sha: H };
    const release = { approvalPr: 162, approvedSha: H, approvedTree: T, parentShas: [P0, H], tree: T };
    const one = (over: Record<string, unknown> = {}, prOver: Record<string, unknown> = {}, branch = "production") =>
      integrityFindings(branch, [{ sha: M, date: "", parents: 2, pr: { ...pr, ...prOver }, release: { ...release, ...over } }], { botLogin: BOT, since: null });
    expect(one()).toEqual([]);
    const finding = [`production:${M.slice(0, 12)}:merged-by-oyueo-mm#162`];
    expect(one({ tree: "5".repeat(40) })).toEqual(finding); // merge changed files beyond the approved head
    expect(one({ parentShas: [P0, "4".repeat(40)] })).toEqual(finding); // merged another head
    expect(one({ parentShas: [H] })).toEqual(finding); // not a merge commit (squash/rebase)
    expect(one({}, { head_sha: "3".repeat(40) })).toEqual(finding); // the PR head moved after the approval
    expect(one({ approvalPr: 161 })).toEqual(finding); // a record of another PR
    expect(one({ approvedTree: null, tree: null })).toEqual(finding); // unreadable tree: fail closed
    expect(one({}, {}, "vercel")).toEqual([`vercel:${M.slice(0, 12)}:merged-by-oyueo-mm#162`]); // only production releases
    expect(integrityFindings("production", [{ sha: M, date: "", parents: 2, pr }], { botLogin: BOT, since: null })).toEqual(finding); // no record
    expect(approvedRelease("production", { pr, release })).toBe(true);
  });

  it("the release record counts only from the App and for that PR; the owner-approval apply writes it", () => {
    const H = "7".repeat(40);
    const rec = (login: string, body: string) => ({ user: { login }, body });
    const body = releaseApprovedRecord("oyueo-mm/r", 162, H, "51202384962");
    expect(body).toMatch(RELEASE_APPROVED);
    expect(body).toContain("https://github.com/oyueo-mm/r/pull/162");
    expect(releaseApprovalSha([rec(BOT, body)], 162, BOT)).toBe(H);
    expect(releaseApprovalSha([rec("oyueo-mm", body)], 162, BOT)).toBeNull(); // a session holding the owner's identity
    expect(releaseApprovalSha([rec(BOT, body)], 161, BOT)).toBeNull();
    expect(releaseApprovalSha([rec(BOT, `x ${body}`)], 162, BOT)).toBeNull(); // the marker must start the comment
    expect(releaseApprovalSha([rec(BOT, body)], 162, undefined)).toBeNull();
    const newer = releaseApprovedRecord("oyueo-mm/r", 162, "2".repeat(40), "9");
    expect(releaseApprovalSha([rec(BOT, body), rec(BOT, newer)], 162, BOT)).toBe("2".repeat(40)); // the newest approval
  });

  it("loadRelease reads the record, parents and trees, and fails closed", async () => {
    const H = "7".repeat(40), M = "9".repeat(40), P0 = "8".repeat(40);
    const commit = { sha: M, parents: [{ sha: P0 }, { sha: H }], commit: { tree: { sha: "6".repeat(40) } } };
    const comments = [{ user: { login: BOT }, body: releaseApprovedRecord("o/r", 162, H, "1") }];
    const get = async (p: string) => { if (p === "repos/o/r/issues/162/comments?per_page=100") return comments; if (p === `repos/o/r/commits/${H}`) return { commit: { tree: { sha: "6".repeat(40) } } }; throw new Error("404"); };
    const r = await loadRelease("o/r", get, commit, { number: 162 }, BOT);
    expect(r).toEqual({ approvalPr: 162, approvedSha: H, approvedTree: "6".repeat(40), parentShas: [P0, H], tree: "6".repeat(40) });
    expect(await loadRelease("o/r", async () => { throw new Error("x"); }, commit, { number: 162 }, BOT)).toBeNull();
    expect(await loadRelease("o/r", async () => [], commit, { number: 162 }, BOT)).toBeNull();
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

describe("integrity watch PR lookup (2026-12-21 false no-pr freeze, issue #147)", () => {
  const R = "o/r", S = "c".repeat(40), noSleep = async () => {};
  const merged = { number: 145, merged_at: "2026-12-21T10:06:13Z", merge_commit_sha: S, merged_by: { login: BOT } };
  const api = (plan: Record<string, (() => unknown)[]>) => {
    const calls: string[] = [];
    const get = async (path: string) => {
      calls.push(path);
      const q = plan[path];
      const f = q && (q.length > 1 ? q.shift()! : q[0]);
      if (!f) throw new Error(`unexpected ${path}`);
      return f();
    };
    return { get, calls };
  };
  const fail = () => { throw new Error("HTTP 502"); };

  it("retries a failed or empty commits/{sha}/pulls before deciding", async () => {
    const { get } = api({ [`repos/${R}/commits/${S}/pulls`]: [fail, () => [], () => [merged]], [`repos/${R}/pulls/145`]: [() => merged] });
    expect(await resolvePr(R, get, S, "x", { sleep: noSleep })).toEqual({ number: 145, merge_commit_sha: S, merged_by: BOT, head_sha: null });
  });

  it("falls back to the merge message, but only when that PR's own merge commit is this sha", async () => {
    const ok = api({ [`repos/${R}/commits/${S}/pulls`]: [() => []], [`repos/${R}/pulls/145`]: [() => merged] });
    expect((await resolvePr(R, ok.get, S, "Merge pull request #145 from claude/x", { sleep: noSleep }))?.number).toBe(145);
    const other = api({ [`repos/${R}/commits/${S}/pulls`]: [() => []], [`repos/${R}/pulls/145`]: [() => ({ ...merged, merge_commit_sha: "d".repeat(40) })] });
    expect(await resolvePr(R, other.get, S, "Merge pull request #145 from claude/x", { sleep: noSleep })).toBeNull();
    const open = api({ [`repos/${R}/commits/${S}/pulls`]: [() => []], [`repos/${R}/pulls/145`]: [() => ({ ...merged, merged_at: null })] });
    expect(await resolvePr(R, open.get, S, "Merge pull request #145 from claude/x", { sleep: noSleep })).toBeNull();
  });

  it("a direct push (no PR anywhere) is still null, so the no-pr finding stands", async () => {
    const { get, calls } = api({ [`repos/${R}/commits/${S}/pulls`]: [() => []] });
    expect(await resolvePr(R, get, S, "fix: direct push", { sleep: noSleep })).toBeNull();
    expect(calls.filter((c) => c.endsWith("/pulls")).length).toBe(3);
  });

  it("a made-up or issue number in a direct push's message (404) is no PR, not a hold (verify 2026-12-21 blocker 1)", async () => {
    const notFound = () => { throw new Error("gh: Not Found (HTTP 404)"); };
    for (const n of ["9999999", "147"]) {
      const { get } = api({ [`repos/${R}/commits/${S}/pulls`]: [() => []], [`repos/${R}/pulls/${n}`]: [notFound] });
      expect(await resolvePr(R, get, S, `Merge pull request #${n} from x`, { sleep: noSleep })).toBeNull();
    }
    // a fallback failure after a primary failure still decides nothing more than the primary: the primary answered once
    const mixed = api({ [`repos/${R}/commits/${S}/pulls`]: [fail, () => []], [`repos/${R}/pulls/9`]: [fail] });
    expect(await resolvePr(R, mixed.get, S, "Merge pull request #9 from x", { sleep: noSleep })).toBeNull();
  });

  it("loadBranch holds a commit whose lookup failed outright only while it is young, then it is a no-pr finding", async () => {
    const T = Date.parse("2026-12-21T12:00:00Z");
    const tip = { object: { sha: S } }, c = { sha: S, parents: [], commit: { message: "fix: x", committer: { date: "2026-12-21T11:00:00Z" } } };
    const mk = () => api({ [`repos/${R}/git/ref/heads/vercel`]: [() => tip], [`repos/${R}/commits/${S}`]: [() => c], [`repos/${R}/commits/${S}/pulls`]: [fail] });
    const young = await loadBranch(R, mk().get, "vercel", "2026-12-01T00:00:00Z", { now: T, sleep: noSleep });
    expect(young.held).toEqual([S]);
    expect(young.commits).toEqual([]);
    const old = await loadBranch(R, mk().get, "vercel", "2026-12-01T00:00:00Z", { now: T + HOLD_MAX_MS, sleep: noSleep });
    expect(old.held).toEqual([]);
    expect(integrityFindings("vercel", old.commits, { botLogin: BOT, since: null })).toEqual([`vercel:${S.slice(0, 12)}:no-pr`]);
  });

  it("an anchored walk checks a backdated direct push and ends only at the anchor (verify 2026-12-21 follow-up)", async () => {
    const A = "a".repeat(40), D = "d".repeat(40), M = "e".repeat(40);
    const commits: Record<string, unknown> = {
      [M]: { sha: M, parents: [{ sha: D }], commit: { message: "Merge pull request #145 from x", committer: { date: "2026-12-21T10:06:13Z" } } },
      [D]: { sha: D, parents: [{ sha: A }], commit: { message: "fix: direct", committer: { date: "2020-01-01T00:00:00Z" } } },
    };
    const mergedM = { ...merged, merge_commit_sha: M };
    const plan = {
      [`repos/${R}/git/ref/heads/vercel`]: [() => ({ object: { sha: M } })],
      [`repos/${R}/commits/${M}`]: [() => commits[M]], [`repos/${R}/commits/${D}`]: [() => commits[D]],
      [`repos/${R}/commits/${M}/pulls`]: [() => [mergedM]], [`repos/${R}/pulls/145`]: [() => mergedM],
      [`repos/${R}/commits/${D}/pulls`]: [() => []],
      [`repos/${R}/commits/${A}`]: [() => ({ sha: A, parents: [], commit: { message: "root", committer: { date: "2019-01-01T00:00:00Z" } } })],
      [`repos/${R}/commits/${A}/pulls`]: [() => []],
    };
    const since = "2026-12-18T14:31:34Z";
    // the old date-bounded walk stops at the backdated commit and never sees it
    const dated = await loadBranch(R, api(plan).get, "vercel", since, { sleep: noSleep });
    expect(integrityFindings("vercel", dated.commits, { botLogin: BOT, since })).toEqual([]);
    const anchored = await loadBranch(R, api(plan).get, "vercel", since, { anchor: A, sleep: noSleep });
    expect(anchored.anchored).toBe(true);
    expect(integrityFindings("vercel", anchored.commits, { botLogin: BOT, since: null })).toEqual([`vercel:${D.slice(0, 12)}:no-pr`]);
    // an anchor the first-parent walk never meets (rewritten history) is reported
    const lost = await loadBranch(R, api(plan).get, "vercel", since, { anchor: "f".repeat(40), sleep: noSleep });
    expect(lost.anchored).toBe(false);
  });

  it("the anchors are full shas for both watched branches", () => {
    for (const b of ["vercel", "production"]) expect(ANCHORS[b as keyof typeof ANCHORS]).toMatch(/^[0-9a-f]{40}$/);
  });

  it("freezeUnchanged: only the exact freeze this run disproved may stand at merge time (verify 2026-12-21 blocker 3)", () => {
    const f = { at: "2026-12-21T10:59:24Z", key: "vercel:abc:no-pr" };
    expect(freezeUnchanged({ frozen: false }, null)).toBe(true);
    expect(freezeUnchanged({ frozen: true, freeze: f }, null)).toBe(false);
    expect(freezeUnchanged({ frozen: true, freeze: { ...f } }, f)).toBe(true);
    expect(freezeUnchanged({ frozen: true, freeze: { at: "2026-12-21T11:00:00Z", key: "vercel:def:merged-by-x#9" } }, f)).toBe(false);
    expect(freezeUnchanged({ frozen: true, freeze: { key: "unreadable:x" } }, f)).toBe(false);
  });

  it("clearRequestedSince: one owner clear request per freeze", () => {
    const runs = [{ display_title: "소유자 승인 clear #147@", created_at: "2026-12-21T10:59:26Z" }];
    expect(clearRequestedSince(runs, 147, "2026-12-21T10:59:24Z")).toBe(true);
    expect(clearRequestedSince(runs, 147, "2026-12-21T13:00:00Z")).toBe(false);
    expect(clearRequestedSince(runs, 14, "2026-12-21T10:00:00Z")).toBe(false);
  });

  it("read errors are a LookupError, never a finding", async () => {
    const { get } = api({ [`repos/${R}/commits/${S}/pulls`]: [fail] });
    await expect(resolvePr(R, get, S, "fix: direct push", { sleep: noSleep })).rejects.toBeInstanceOf(LookupError);
  });

  const watch = (body: string, at = "2026-12-21T10:59:24Z", login = WATCH_BOT) => ({ body, user: { login }, created_at: at });
  const freezeBody = (...f: string[]) => [`MJU-INTEGRITY freeze key=${f[0]}`, "", "...", "", ...f.map((x) => `- finding: ${x}`)].join("\n");
  const issue = (first: ReturnType<typeof watch>, comments: ReturnType<typeof watch>[] = []) => [{ number: 147, ...first, comments }];

  it("recheckableFreeze: only the watch's own lookup findings since the last clear", () => {
    expect(recheckableFreeze(issue(watch(freezeBody(`vercel:${S.slice(0, 12)}:no-pr`, "production:rules-unreadable"))), BOT, WATCH_BOT))
      .toEqual({ issue: 147, findings: [`vercel:${S.slice(0, 12)}:no-pr`, "production:rules-unreadable"] });
    // a real bypass or rules change in the same record keeps the whole freeze for the owner
    expect(recheckableFreeze(issue(watch(freezeBody(`vercel:${S.slice(0, 12)}:no-pr`, `vercel:${S.slice(0, 12)}:merged-by-oyueo-mm#9`))), BOT, WATCH_BOT)).toBeNull();
    expect(recheckableFreeze(issue(watch(freezeBody("vercel:verify-not-required"))), BOT, WATCH_BOT)).toBeNull();
    expect(recheckableFreeze(issue(watch(freezeBody(`vercel:${S.slice(0, 12)}:not-merge-commit#9`))), BOT, WATCH_BOT)).toBeNull();
    // a freeze posted by anyone else (a person, a session) is never lifted automatically
    expect(recheckableFreeze(issue(watch(freezeBody(`vercel:${S.slice(0, 12)}:no-pr`), undefined, "oyueo-mm")), BOT, WATCH_BOT)).toBeNull();
    expect(recheckableFreeze(issue(watch(freezeBody(`vercel:${S.slice(0, 12)}:no-pr`)), [watch("MJU-INTEGRITY freeze key=manual", "2026-12-21T11:00:00Z", "oyueo-mm")]), BOT, WATCH_BOT)).toBeNull();
    // not frozen (cleared by the App after the freeze)
    expect(recheckableFreeze(issue(watch(freezeBody(`vercel:${S.slice(0, 12)}:no-pr`)), [watch("MJU-INTEGRITY clear run=1", "2026-12-21T12:22:05Z", BOT)]), BOT, WATCH_BOT)).toBeNull();
    // only records after the last clear count: an older owner-cleared record does not block a new lookup freeze
    const later = issue(watch(freezeBody("vercel:verify-not-required"), "2026-12-20T00:00:00Z"), [watch("MJU-INTEGRITY clear run=1", "2026-12-20T01:00:00Z", BOT), watch(freezeBody(`vercel:${S.slice(0, 12)}:no-pr`))]);
    expect(recheckableFreeze(later, BOT, WATCH_BOT)?.findings).toEqual([`vercel:${S.slice(0, 12)}:no-pr`]);
  });

  const opts = { botLogin: BOT, appId: "7", resolve: (r: string, g: (p: string) => Promise<unknown>, s: string, m: string) => resolvePr(r, g, s, m, { sleep: noSleep }) };
  const goodRules = [
    { type: "pull_request" }, { type: "non_fast_forward" }, { type: "deletion" },
    { type: "required_status_checks", parameters: { required_status_checks: [{ context: "verify" }, { context: "merge-guard", integration_id: 7 }] } },
  ];
  const commit = { sha: S, parents: [{}, {}], commit: { message: "Merge pull request #145 from claude/x" } };

  it("freezeDisproved: a no-pr commit that now resolves to an App merge, and rules that now read clean", async () => {
    const { get } = api({ [`repos/${R}/commits/${S.slice(0, 12)}`]: [() => commit], [`repos/${R}/commits/${S}/pulls`]: [() => [merged]], [`repos/${R}/pulls/145`]: [() => merged], [`repos/${R}/rules/branches/production`]: [() => goodRules] });
    expect(await freezeDisproved(R, get, { issue: 147, findings: [`vercel:${S.slice(0, 12)}:no-pr`, "production:rules-unreadable"] }, opts)).toBe(true);
  });

  it("freezeDisproved stays false for a real direct push, another merger, bad rules or any read error", async () => {
    const f = { issue: 147, findings: [`vercel:${S.slice(0, 12)}:no-pr`] };
    const direct = api({ [`repos/${R}/commits/${S.slice(0, 12)}`]: [() => ({ ...commit, commit: { message: "fix: direct" } })], [`repos/${R}/commits/${S}/pulls`]: [() => []] });
    expect(await freezeDisproved(R, direct.get, f, opts)).toBe(false);
    const admin = { ...merged, merged_by: { login: "oyueo-mm" } };
    const other = api({ [`repos/${R}/commits/${S.slice(0, 12)}`]: [() => commit], [`repos/${R}/commits/${S}/pulls`]: [() => [admin]], [`repos/${R}/pulls/145`]: [() => admin] });
    expect(await freezeDisproved(R, other.get, f, opts)).toBe(false);
    const rules = api({ [`repos/${R}/rules/branches/vercel`]: [() => goodRules.slice(1)] });
    expect(await freezeDisproved(R, rules.get, { issue: 147, findings: ["vercel:rules-unreadable"] }, opts)).toBe(false);
    const down = api({ [`repos/${R}/commits/${S.slice(0, 12)}`]: [fail] });
    expect(await freezeDisproved(R, down.get, f, opts)).toBe(false);
    const lookupDown = api({ [`repos/${R}/commits/${S.slice(0, 12)}`]: [() => commit], [`repos/${R}/commits/${S}/pulls`]: [fail], [`repos/${R}/pulls/145`]: [fail] });
    expect(await freezeDisproved(R, lookupDown.get, f, opts)).toBe(false);
    const wrongSha = api({ [`repos/${R}/commits/${S.slice(0, 12)}`]: [() => ({ ...commit, sha: "e".repeat(40) })] });
    expect(await freezeDisproved(R, wrongSha.get, f, opts)).toBe(false);
    expect(await freezeDisproved(R, direct.get, f, { ...opts, appId: "" })).toBe(false);
  });
});
