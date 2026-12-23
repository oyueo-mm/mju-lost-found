// The approved writes of owner-approval.yml through the REAL github-write.mjs; only the `gh` process is faked.
// 2026-12-23 #179: postAppComment refused the release approval record and no test reached that function.
import { execFileSync } from "node:child_process";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as write from "./github-write.mjs";
import { applyFailed, failedApprovalCandidate, RELEASE_APPROVED } from "./hardening.mjs";
import { applyApproval } from "./owner-approval.mjs";

vi.mock("node:child_process", () => ({ execFileSync: vi.fn(() => "{}") }));

const REPO = "oyueo-mm/mju-lost-found";
const SHA = "a".repeat(40);
const gh = vi.mocked(execFileSync);
/** Every request as {route, body, token} */
const sent = () => gh.mock.calls.map((c) => {
  const [, args, opts] = c as unknown as [string, string[], { input?: string; env?: Record<string, string> }];
  return { route: args.slice(2, 4).join(" "), body: opts.input ? JSON.parse(opts.input) : null, token: opts.env?.GH_TOKEN };
});

beforeEach(() => {
  vi.stubEnv("GITHUB_ACTIONS", "true");
  vi.stubEnv("MJU_MERGE_TOKEN", "app-token");
  gh.mockClear();
});
afterEach(() => { vi.unstubAllEnvs(); });

describe("applyApproval with the real write functions", () => {
  it("release: App status, then the App's record the integrity watch reads; no merge", () => {
    applyApproval(REPO, { kind: "release", pr: 179, sha: SHA }, "51276147857", write, []);
    const [status, comment, ...rest] = sent();
    expect(rest).toEqual([]);
    expect(status).toMatchObject({ route: `POST repos/${REPO}/statuses/${SHA}`, token: "app-token", body: { state: "success", context: "merge-guard" } });
    expect(comment).toMatchObject({ route: `POST repos/${REPO}/issues/179/comments`, token: "app-token" });
    expect(comment.body.body).toMatch(RELEASE_APPROVED);
  });
  it("merge: the App's owner record, then the executor", () => {
    applyApproval(REPO, { kind: "merge", pr: 5, sha: SHA }, "1", write, []);
    expect(sent()[0].body.body).toMatch(new RegExp(`^MJU-FIND-OWNER-APPROVED pr=5 sha=${SHA} run=1\\n`));
    expect(sent()[1].route).toContain("actions/workflows/auto-merge.yml/dispatches");
  });
  it("clear: the App's integrity record, then the executor", () => {
    applyApproval(REPO, { kind: "clear", pr: 147, sha: "" }, "2", write, []);
    expect(sent()[0].body.body).toMatch(/^MJU-INTEGRITY clear run=2\n/);
    expect(sent()).toHaveLength(2);
  });
  it("App comments still carry nothing else", () => {
    for (const body of ["hello", "MJU-FIND-VERIFY sha=x", "MJU-FIND-SECURITY sha=x", "MJU-FIND-DECISION decision=merge", "MJU-FIND-RELEASE pr=1", "MJU-FIND-RELEASE-APPROVEDX pr=1", " MJU-FIND-RELEASE-APPROVED pr=1", "x\nMJU-FIND-RELEASE-APPROVED pr=1"]) {
      expect(() => write.postAppComment(REPO, 1, body)).toThrow(/record only/);
    }
    expect(gh).not.toHaveBeenCalled();
  });
});

describe("failed apply after an approval", () => {
  const run = (over: object) => ({ id: 9, display_title: `소유자 승인 release #179@${SHA.slice(0, 7)}`, status: "completed", conclusion: "failure", created_at: "2026-12-23T07:00:00Z", ...over });
  it("looks at the newest run of this head only", () => {
    expect(failedApprovalCandidate([run({})], "release", 179, SHA)?.id).toBe(9);
    expect(failedApprovalCandidate([run({}), run({ id: 10, conclusion: "success", created_at: "2026-12-23T08:00:00Z" })], "release", 179, SHA)).toBeNull();
    expect(failedApprovalCandidate([run({ status: "waiting", conclusion: null })], "release", 179, SHA)).toBeNull();
    expect(failedApprovalCandidate([run({})], "release", 179, "b".repeat(40))).toBeNull();
    expect(failedApprovalCandidate(null, "release", 179, SHA)).toBeNull();
  });
  it("reports a failed apply, not a rejection", () => {
    expect(applyFailed([{ name: "approve", conclusion: "success" }, { name: "apply", conclusion: "failure" }])).toBe(true);
    expect(applyFailed([{ name: "approve", conclusion: "failure" }, { name: "apply", conclusion: "skipped" }])).toBe(false);
    expect(applyFailed([{ name: "review", conclusion: "failure" }])).toBe(false);
  });
});
