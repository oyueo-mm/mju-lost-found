// Auto-merge expansion (2026-12-16, docs/operations/AUTO-MERGE.md 9장): workflow audit, irreversible data changes,
// prerequisite PRs, edited verification records and the executor's plan. Pure functions only: no network, no gh.
import { createVerify, generateKeyPairSync } from "node:crypto";
import { appJwt, appManifest, environmentProblems, installationProblems } from "../../.github/tools/setup/automerge-setup.mjs";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { auditWorkflow, writeScopes, workflowEvents } from "./workflow-audit.mjs";
import { guardDecision, irreversibleDataChanges, ownerMergeReasons } from "./merge-guard.mjs";
import { dependsOn, evaluate } from "./merge-readiness.mjs";
import { findVerification } from "./verification.mjs";
import { awaitMergeTest, mergeTestName, pickMergeTest, planActions, postedNotices, runIdFromCheck, trustedMergeTestRun } from "./merge-executor.mjs";

const SHA = "a".repeat(40);
const TIP = "c".repeat(40);
const CI = ".github/workflows/ci.yml";
const ciText = readFileSync(join(process.cwd(), CI), "utf8");
const baseWf = `name: X
on:
  pull_request:
  push:
    branches: [vercel]
permissions:
  contents: read
jobs:
  a:
    runs-on: ubuntu-24.04
    steps:
      - uses: actions/checkout@${"1".repeat(40)} # v7
      - run: npm test
`;
const NEW = ".github/workflows/lint.yml";

describe("workflow audit (what a workflow change may not do without the owner)", () => {
  it("an added ordinary step, a timeout or a new SHA-pinned GitHub action is harmless", () => {
    const head = baseWf.replace("      - run: npm test\n", `      - run: npm test\n      - run: npm run lint\n      - uses: actions/cache/restore@${"2".repeat(40)}\n        with: { path: x, key: y }\n`);
    expect(auditWorkflow(NEW, baseWf, head)).toEqual([]);
  });
  it("ci.yml (the required verify gate and the merge-test) is protected: no change to it is auditable", () => {
    // PR #81 verification: a step/job `if:`, a `shell:` or a removed merge line hollowed the gate out unnoticed
    expect(auditWorkflow(CI, ciText, ciText)).toEqual([`workflow:protected:${CI}`]);
    expect(auditWorkflow(CI, ciText, ciText.replace("      - name: Quality gate", "      - name: Quality gate\n        if: github.event_name == 'push'"))).toEqual([`workflow:protected:${CI}`]);
  });
  it("another workflow may not produce a gate's check name (it could stand in for verify or the merge-test)", () => {
    const named = (n: string) => baseWf.replace("  a:\n", `  a:\n    name: ${n}\n`);
    expect(auditWorkflow(NEW, null, baseWf.replace("  a:\n", "  verify:\n"), { status: "added" }).join(" ")).toMatch(/gate-name/);
    expect(auditWorkflow(NEW, null, named("verify"), { status: "added" }).join(" ")).toMatch(/gate-name/);
    expect(auditWorkflow(NEW, null, named("'merge-test #1 head=x'"), { status: "added" }).join(" ")).toMatch(/gate-name/);
    expect(auditWorkflow(NEW, null, named("Merge-Guard"), { status: "added" }).join(" ")).toMatch(/gate-name/);
    expect(auditWorkflow(NEW, null, named("${{ matrix.n }}"), { status: "added" }).join(" ")).toMatch(/dynamic-name/);
    expect(auditWorkflow(NEW, null, named("lint"), { status: "added" })).toEqual([]);
  });
  it("privileged triggers, wider permissions, secrets, environments and runners need the owner", () => {
    const cases: [string, RegExp][] = [
      [baseWf.replace("  pull_request:\n", "  pull_request_target:\n"), /event\+pull_request_target/],
      [baseWf.replace("  push:\n", "  workflow_run:\n    workflows: [CI]\n  push:\n"), /event\+workflow_run/],
      [baseWf.replace("  contents: read", "  contents: write"), /permission\+contents/],
      [baseWf.replace("permissions:\n  contents: read", "permissions: { contents: read, pull-requests: write }"), /permission\+pull-requests/],
      [baseWf.replace("permissions:\n  contents: read", "permissions: write-all"), /write-all/],
      [baseWf.replace("permissions:\n  contents: read\n", ""), /no-top-level-permissions/],
      [baseWf.replace("run: npm test", "run: echo ${{ secrets.VERCEL_TOKEN }}"), /secret\+VERCEL_TOKEN/],
      [baseWf.replace("run: npm test", "run: npm test # ${{ secrets.VERCEL_TOKEN }}"), /secret\+VERCEL_TOKEN/],
      [baseWf.replace("run: npm test", "run: echo ${{ toJSON(secrets) }}"), /secret\+dynamic/],
      [baseWf.replace("    runs-on: ubuntu-24.04", "    runs-on: ubuntu-24.04\n    environment: preview"), /environment\+preview/],
      [baseWf.replace("ubuntu-24.04", "self-hosted"), /self-hosted/],
      [baseWf.replace(`actions/checkout@${"1".repeat(40)}`, "actions/checkout@v7"), /unpinned/],
      [baseWf.replace(`actions/checkout@${"1".repeat(40)}`, `evil/checkout@${"1".repeat(40)}`), /action\+evil\/checkout/],
      [baseWf.replace("      - run: npm test", "      - run: npm test\n        continue-on-error: true"), /continue-on-error/],
      [baseWf.replace("# v7", "# v7\n        with: { ref: ${{ github.event.pull_request.head.sha }} }"), /pr-checkout/],
    ];
    for (const [head, re] of cases) expect(auditWorkflow(NEW, baseWf, head).join(" ")).toMatch(re);
  });
  it("protected workflows, removals, renames and files outside workflows/ are never auditable", () => {
    expect(auditWorkflow(".github/workflows/merge-guard.yml", baseWf, baseWf)).toEqual(["workflow:protected:.github/workflows/merge-guard.yml"]);
    expect(auditWorkflow(".github/workflows/auto-merge.yml", baseWf, baseWf)[0]).toMatch(/protected/);
    expect(auditWorkflow(".github/workflows/deploy-preview.yml", baseWf, baseWf)[0]).toMatch(/protected/);
    expect(auditWorkflow(NEW, baseWf, null, { status: "removed" })[0]).toMatch(/removed/);
    expect(auditWorkflow(NEW, baseWf, baseWf, { previous: ".github/workflows/old.yml" })[0]).toMatch(/not-auditable/);
    expect(auditWorkflow(".github/dependabot.yml", baseWf, baseWf)[0]).toMatch(/not-auditable/);
  });
  it("a new workflow file is compared with an empty base", () => {
    expect(auditWorkflow(NEW, null, baseWf, { status: "added" })).toEqual([]);
    expect(auditWorkflow(NEW, null, baseWf.replace("  contents: read", "  contents: write"), { status: "added" }).join(" ")).toMatch(/permission\+contents/);
  });
  it("reads events and write scopes in every YAML form", () => {
    expect([...workflowEvents("on: [push, pull_request]\n")!]).toEqual(["push", "pull_request"]);
    expect([...workflowEvents("on: push\n")!]).toEqual(["push"]);
    expect(workflowEvents("name: x\n")).toBeNull();
    expect(writeScopes("permissions:\n  pull-requests: write # comment\n  contents: 'write'\n")).toEqual({ "pull-requests": 1, contents: 1 });
  });
});

describe("owner-merge reasons: workflows and irreversible data changes", () => {
  const high = { risk: "high", riskReasons: [] } as never;
  const f = (filename: string, patch = "+x", status = "modified") => ({ filename, patch, status });
  it("an audited, harmless workflow change is not infrastructure once isolation is on", () => {
    expect(ownerMergeReasons(high, { author: "oyueo-mm", files: [f(NEW)], isolation: true, workflows: [] })).toEqual([]);
  });
  it("without an audit result, or with any audit reason, it stays the owner's", () => {
    expect(ownerMergeReasons(high, { author: "oyueo-mm", files: [f(NEW)], isolation: true })).toContain(`high:infra:${NEW}`);
    const r = ownerMergeReasons(high, { author: "oyueo-mm", files: [f(NEW)], isolation: true, workflows: [`workflow:permission+contents:${NEW}`] });
    expect(r).toContain(`workflow:permission+contents:${NEW}`);
    expect(r).toContain(`high:infra:${NEW}`);
    expect(ownerMergeReasons(high, { author: "oyueo-mm", files: [f(NEW)], isolation: true, workflows: ["workflow:unreadable:api"] })).toContain(`high:infra:${NEW}`);
    expect(ownerMergeReasons(high, { author: "oyueo-mm", files: [f(CI)], isolation: true, workflows: [`workflow:protected:${CI}`] })).toContain(`high:infra:${CI}`);
  });
  it("other .github files and scripts/ci stay infrastructure even with a clean workflow audit", () => {
    expect(ownerMergeReasons(high, { author: "oyueo-mm", files: [f(NEW), f("scripts/ci/merge-guard.mjs")], isolation: true, workflows: [] })[0]).toMatch(/^high:infra:scripts\/ci/);
    expect(ownerMergeReasons(high, { author: "oyueo-mm", files: [f(".github/dependabot.yml")], isolation: true, workflows: [] })[0]).toMatch(/^high:infra:/);
  });
  it("migrations: only additive statements merge without the owner (allow-list, fail-closed)", () => {
    const mig = "prisma/migrations/20261216_x/migration.sql";
    const add = (sql: string) => irreversibleDataChanges([f(mig, sql.split("\n").map((l) => `+${l}`).join("\n"), "added")]);
    // what Prisma generates for additive changes
    for (const sql of [
      "CREATE TABLE a (id int);\nALTER TABLE a ADD COLUMN b text;",
      '-- CreateEnum\nCREATE TYPE "Kind" AS ENUM (\'a\', \'b\');',
      'ALTER TYPE "Kind" ADD VALUE IF NOT EXISTS \'c\';',
      'CREATE UNIQUE INDEX "x_key" ON "Post"("x");\nCREATE INDEX IF NOT EXISTS "y_idx" ON "Post" USING hnsw ("e" vector_cosine_ops);',
      'ALTER TABLE "Post" ADD CONSTRAINT "Post_u_fkey" FOREIGN KEY ("u") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;',
      'ALTER TABLE "Post" ADD COLUMN "a" TEXT NOT NULL DEFAULT \'drop; table\',\nADD COLUMN "b" INTEGER;',
      'ALTER TABLE "Post" ALTER COLUMN "a" DROP NOT NULL;\nALTER TABLE "Post" ALTER COLUMN "b" SET DEFAULT 0;',
      "-- DROP TABLE a (comment only)\n/* DELETE FROM a */\nCREATE TABLE b (id int);",
    ]) expect(add(sql), sql).toEqual([]);
    // anything else, in any spelling (PR #81 verification cases included)
    for (const sql of [
      "DROP TABLE a;", "ALTER TABLE a DROP COLUMN b;", 'ALTER TABLE "Item" DROP "x";', "DROP\nTABLE a;", "DROP/**/TABLE a;",
      "DELETE FROM a;", 'UPDATE "Post" SET x = 1;', 'UPDATE "Item" AS i SET x = 1;', "UPDATE ONLY a SET x = 1;", "TRUNCATE a;",
      "ALTER TABLE a ALTER COLUMN b TYPE int;", "ALTER TABLE a ALTER COLUMN b SET NOT NULL;", "ALTER TABLE a RENAME COLUMN b TO c;",
      'ALTER TABLE a RENAME "a" TO "b";', "ALTER TYPE k RENAME VALUE 'a' TO 'b';", "ALTER ROLE app BYPASSRLS;",
      "MERGE INTO a USING b ON a.id = b.id WHEN MATCHED THEN DELETE;", "GRANT SELECT ON a TO anon;", "REVOKE ALL ON a FROM anon;",
      "ALTER TABLE a ENABLE ROW LEVEL SECURITY;", "ALTER TABLE a ADD COLUMN b int, DROP COLUMN c;", "CREATE EXTENSION x;",
      "INSERT INTO a VALUES (1);", "CREATE TABLE a AS SELECT * FROM b;", "CREATE TRIGGER t BEFORE INSERT ON a FOR EACH ROW EXECUTE FUNCTION f();",
    ]) expect(add(sql), sql).toEqual([`data:non-additive-sql:${mig}`]);
    // not readable for sure → the owner's
    for (const sql of ["CREATE FUNCTION f() RETURNS int AS $$ SELECT 1 $$ LANGUAGE sql;", "DO $x$ BEGIN END $x$;", "CREATE TABLE a (b text DEFAULT 'x);", "/* DROP TABLE a;"]) {
      expect(add(sql), sql).toEqual([`data:migration-unparsed:${mig}`]);
    }
    expect(irreversibleDataChanges([f(mig, "+CREATE TABLE a (id int);", "modified")])).toEqual([`data:migration-modified:${mig}`]);
    expect(irreversibleDataChanges([f(mig, "", "removed")])).toEqual([`data:migration-removed:${mig}`]);
    expect(irreversibleDataChanges([{ filename: mig, status: "added" }])).toEqual([`data:migration-unreadable:${mig}`]);
    expect(ownerMergeReasons(high, { author: "oyueo-mm", files: [f(mig, "+DROP TABLE a;", "added")], isolation: true, workflows: [] })).toContain(`data:non-additive-sql:${mig}`);
  });
});

describe("prerequisite PRs (Depends-on)", () => {
  it("parses the body", () => {
    expect(dependsOn("설명\nDepends-on: #75, #71\n- 선행 PR: #64\n본문 #99", 80)).toEqual([75, 71, 64]);
    expect(dependsOn("depends-on: #80", 80)).toEqual([]);
    expect(dependsOn(null)).toEqual([]);
  });
  it("waits for an open prerequisite, blocks on a closed one, passes a merged one", () => {
    const pr = { number: 78, state: "open", draft: false, mergeable: true, mergeable_state: "clean", head: { sha: SHA }, base: { ref: "vercel" }, labels: [], changed_files: 1 };
    const base = { pr, files: [{ filename: "docs/x.md", patch: "+x", status: "modified" }], checkRuns: [{ name: "verify", status: "completed", conclusion: "success" }], comments: [] };
    expect(evaluate({ ...base, dependencies: [{ number: 75, state: "open", merged: false }] }).waiting.map((w: { code: string }) => w.code)).toEqual(["dependency-open"]);
    expect(evaluate({ ...base, dependencies: [{ number: 75, state: "closed", merged: false }] }).blockers.map((w: { code: string }) => w.code)).toEqual(["dependency-closed"]);
    expect(evaluate({ ...base, dependencies: [{ number: 75, error: true }] }).waiting.map((w: { code: string }) => w.code)).toEqual(["dependency-unreadable"]);
    expect(evaluate({ ...base, dependencies: [{ number: 75, state: "closed", merged: true }] }).ready).toBe(true);
  });
});

describe("verification records: an edited record never passes", () => {
  const c = (over: object) => ({ author_association: "OWNER", created_at: "2026-12-16T01:00:00Z", updated_at: "2026-12-16T01:00:00Z", body: `MJU-FIND-VERIFY sha=${SHA} risk=high result=pass blockers=0 scope=x`, ...over });
  it("unedited pass counts", () => {
    expect(findVerification([c({})], SHA).current).toMatchObject({ result: "pass" });
  });
  it("an edited newest record is a blocker, and hiding a fail by editing it does not uncover the older pass", () => {
    const edited = c({ created_at: "2026-12-16T02:00:00Z", updated_at: "2026-12-16T02:05:00Z" });
    expect(findVerification([c({}), edited], SHA).current).toMatchObject({ result: "edited" });
  });
  it("a new record after the edited one counts again", () => {
    const edited = c({ created_at: "2026-12-16T02:00:00Z", updated_at: "2026-12-16T02:05:00Z" });
    expect(findVerification([edited, c({ created_at: "2026-12-16T03:00:00Z", updated_at: "2026-12-16T03:00:00Z" })], SHA).current).toMatchObject({ result: "pass" });
  });
});

describe("auto-merge executor plan", () => {
  const ok = { state: "success", owner: [], autoEligible: true };
  const item = (number: number, over: Record<string, unknown> = {}) => ({
    number, head: String(number % 10).repeat(40), base: "vercel", sameRepo: true, author: "oyueo-mm",
    readiness: { blockers: [], waiting: [] }, guard: ok, guardStatus: "success", notices: new Set<string>(), ciRun: null, ciCompletedAt: null, ...over,
  });
  const ctx = (over: Record<string, unknown> = {}) => ({ tip: TIP, now: Date.parse("2026-12-16T10:00:00Z"), behind: {}, mergeTests: {}, containedBases: new Set<string>(), ...over });

  it("an up-to-date eligible PR merges, pinned to its head; only the first one per round", () => {
    const { actions } = planActions([item(71), item(75)], ctx({ behind: { 71: 0, 75: 0 } }));
    expect(actions).toEqual([{ kind: "merge", number: 71, head: "1".repeat(40), why: "up-to-date" }]);
  });
  it("behind vercel: merge-test first, wait while it runs, merge only after it passed for this head and tip", () => {
    expect(planActions([item(71)], ctx({ behind: { 71: 2 } })).actions).toEqual([{ kind: "merge-test", number: 71, head: "1".repeat(40), tip: TIP }]);
    const running = planActions([item(71), item(75)], ctx({ behind: { 71: 2, 75: 0 }, mergeTests: { 71: { status: "in_progress", conclusion: null } } }));
    expect(running.actions).toEqual([]);
    expect(running.wait).toMatch(/#71: merge-test 진행 중/);
    expect(running.running).toEqual({ number: 71, head: "1".repeat(40) });
    // queue order flipped between runs (#49 ahead of #77, measured 2026-12-16): the tested / running one still goes first
    const tested = planActions([item(49), item(77)], ctx({ behind: { 49: 3, 77: 3 }, mergeTests: { 77: { status: "completed", conclusion: "success" } } }));
    expect(tested.actions).toHaveLength(1);
    expect(tested.actions[0]).toMatchObject({ kind: "merge", number: 77 });
    const busy = planActions([item(49), item(77)], ctx({ behind: { 49: 3, 77: 3 }, mergeTests: { 77: { status: "queued", conclusion: null } } }));
    expect(busy.actions).toEqual([]);
    expect(busy.running).toEqual({ number: 77, head: "7".repeat(40) });
    expect(planActions([item(71)], ctx({ behind: { 71: 2 }, mergeTests: { 71: { status: "completed", conclusion: "success" } } })).actions[0]).toMatchObject({ kind: "merge", number: 71 });
  });
  it("a failed merge-test posts one notice and the queue moves on to the next PR", () => {
    const { actions } = planActions([item(71), item(77)], ctx({ behind: { 71: 2, 77: 0 }, mergeTests: { 71: { status: "completed", conclusion: "failure" } } }));
    expect(actions.map((a: { kind: string; number: number }) => `${a.kind}#${a.number}`)).toEqual(["notice#71", "merge#77"]);
    const again = planActions([item(71, { notices: new Set([`merge-test:${"1".repeat(40)}:${TIP}`]) })], ctx({ behind: { 71: 2 }, mergeTests: { 71: { status: "completed", conclusion: "failure" } } }));
    expect(again.actions).toEqual([]);
  });
  it("never merges a PR that is not success, needs the owner, has no posted success status, or is not ours", () => {
    const items = [
      item(1, { guard: { state: "pending", owner: [], autoEligible: false } }),
      item(2, { guard: { state: "success", owner: ["high"], autoEligible: false } }),
      item(3, { guardStatus: "pending" }),
      item(4, { sameRepo: false }),
      item(5, { author: "someone" }),
      item(6, { base: "claude/x" }),
    ];
    const behind = Object.fromEntries(items.map((i) => [i.number, 0]));
    expect(planActions(items, ctx({ behind })).actions.filter((a: { kind: string }) => a.kind === "merge")).toEqual([]);
  });
  it("unknown distance to vercel: wait, never merge", () => {
    const r = planActions([item(71)], ctx({ behind: { 71: null } }));
    expect(r.actions).toEqual([]);
    expect(r.wait).toMatch(/#71/);
  });
  it("retargets a stacked PR once its base is contained in vercel (never production/main)", () => {
    expect(planActions([item(78, { base: "claude/photo-mask" })], ctx({ containedBases: new Set(["claude/photo-mask"]) })).actions).toEqual([{ kind: "retarget", number: 78, from: "claude/photo-mask" }]);
    expect(planActions([item(78, { base: "claude/photo-mask" })], ctx()).actions).toEqual([]);
    expect(planActions([item(78, { base: "production" })], ctx({ containedBases: new Set(["production"]) })).actions).toEqual([]);
  });
  it("conflict notice once per head; verification nudge only after 60 minutes of green CI", () => {
    const conflict = { blockers: [{ code: "conflict" }], waiting: [] };
    expect(planActions([item(75, { readiness: conflict, guard: { state: "failure", owner: [] } })], ctx()).actions[0]).toMatchObject({ kind: "notice", key: `conflict:${"5".repeat(40)}` });
    expect(planActions([item(75, { readiness: conflict, guard: { state: "failure", owner: [] }, notices: new Set([`conflict:${"5".repeat(40)}`]) })], ctx()).actions).toEqual([]);
    const waitV = { blockers: [], waiting: [{ code: "verification-missing" }] };
    expect(planActions([item(71, { readiness: waitV, ciCompletedAt: "2026-12-16T09:30:00Z" })], ctx()).actions).toEqual([]);
    expect(planActions([item(71, { readiness: waitV, ciCompletedAt: "2026-12-16T08:30:00Z" })], ctx()).actions[0]).toMatchObject({ kind: "notice", key: `verify:${"1".repeat(40)}` });
  });
  it("re-runs only a cancelled or timed-out FIRST attempt of CI", () => {
    const failed = { blockers: [{ code: "ci-failed" }], waiting: [] };
    expect(planActions([item(71, { readiness: failed, ciRun: { id: 9, attempt: 1, conclusion: "cancelled" } })], ctx()).actions).toEqual([{ kind: "rerun", number: 71, runId: 9 }]);
    expect(planActions([item(71, { readiness: failed, ciRun: { id: 9, attempt: 2, conclusion: "cancelled" } })], ctx()).actions).toEqual([]);
    expect(planActions([item(71, { readiness: failed, ciRun: { id: 9, attempt: 1, conclusion: "failure" } })], ctx()).actions).toEqual([]);
  });
  it("helpers: notice markers, merge-test check name, run id from a check run", () => {
    expect([...postedNotices([{ body: "x\n\n<!-- mju-automerge:conflict:abc123 -->" }, { body: "<!-- other -->" }])]).toEqual(["conflict:abc123"]);
    expect(mergeTestName(71, SHA)).toBe(`merge-test #71 head=${SHA}`);
    expect(runIdFromCheck({ details_url: "https://github.com/o/r/actions/runs/123/job/456" })).toBe(123);
    expect(runIdFromCheck({ details_url: "https://example.com" })).toBeNull();
  });
  it("the applying job waits (bounded) for the merge-test it started: GITHUB_TOKEN runs wake no workflow_run", async () => {
    let clock = 0;
    const opts = { minutes: 2, pollSec: 30, sleep: async (ms: number) => { clock += ms; }, now: () => clock };
    const states = ["queued", "in_progress", "completed"];
    let i = 0;
    const gh = async (path: string) => {
      expect(path).toContain(`commits/${TIP}/check-runs?check_name=${encodeURIComponent(`merge-test #77 head=${SHA}`)}`);
      const status = states[Math.min(i++, 2)];
      return { check_runs: [{ app: { slug: "github-actions" }, started_at: "x", status, conclusion: status === "completed" ? "success" : null }] };
    };
    expect(await awaitMergeTest("o/r", gh, TIP, 77, SHA, opts)).toBe("success");
    clock = 0;
    expect(await awaitMergeTest("o/r", async () => ({ check_runs: [] }), TIP, 77, SHA, opts)).toBeNull(); // never appeared → timeout
    clock = 0;
    expect(await awaitMergeTest("o/r", async () => { throw new Error("502"); }, TIP, 77, SHA, opts)).toBeNull(); // read errors only end the wait
  });
  it("a merge-test success counts only from vercel's ci.yml dispatched on the tip", () => {
    const repo = "oyueo-mm/mju-lost-found";
    const ok = { event: "workflow_dispatch", path: ".github/workflows/ci.yml", head_branch: "vercel", head_sha: TIP, repository: { full_name: repo }, head_repository: { full_name: repo } };
    expect(trustedMergeTestRun(ok, repo, TIP)).toBe(true);
    expect(pickMergeTest([{ app: { slug: "evil" }, started_at: "2026-12-16T10:00:00Z" }, { app: { slug: "github-actions" }, started_at: "2026-12-16T09:00:00Z", id: 1 }])).toMatchObject({ id: 1 });
    expect(pickMergeTest([])).toBeNull();
    expect(trustedMergeTestRun(null, repo, TIP)).toBe(false);
    expect(trustedMergeTestRun({ ...ok, event: "pull_request" }, repo, TIP)).toBe(false);
    expect(trustedMergeTestRun({ ...ok, path: ".github/workflows/evil.yml" }, repo, TIP)).toBe(false);
    expect(trustedMergeTestRun({ ...ok, head_branch: "claude/x" }, repo, TIP)).toBe(false);
    expect(trustedMergeTestRun({ ...ok, head_sha: SHA }, repo, TIP)).toBe(false);
    expect(trustedMergeTestRun({ ...ok, head_repository: { full_name: "fork/x" } }, repo, TIP)).toBe(false);
  });
});

describe("merge-guard: guard decision with a clean workflow audit and isolation on", () => {
  it("a high, verified PR touching only ci.yml (audited) is success; without isolation it stays the owner's", () => {
    const files = [{ filename: CI, patch: "+      - run: echo", status: "modified" }];
    const pr = { number: 90, state: "open", draft: false, mergeable: true, mergeable_state: "clean", head: { sha: SHA }, base: { ref: "vercel" }, labels: [], changed_files: 1 };
    const r = evaluate({ pr, files, checkRuns: [{ name: "verify", status: "completed", conclusion: "success" }], comments: [{ author_association: "OWNER", created_at: "x", body: `MJU-FIND-VERIFY sha=${SHA} risk=high result=pass blockers=0 scope=x` }] });
    expect(guardDecision(r, { author: "oyueo-mm", files, isolation: true, workflows: [] }).state).toBe("success");
    expect(guardDecision(r, { author: "oyueo-mm", files, isolation: false, workflows: [] }).owner).toContain("high");
  });
});

describe("owner setup for the auto-merge App (pure parts)", () => {
  it("the manifest asks for exactly contents/pull_requests/workflows write + metadata read, no webhook, private", () => {
    const m = appManifest("x", "http://127.0.0.1:1/callback");
    expect(m.default_permissions).toEqual({ contents: "write", pull_requests: "write", workflows: "write", metadata: "read" });
    expect(m).toMatchObject({ public: false, default_events: [], hook_attributes: { active: false } });
  });
  it("installation: only this repository, only these permissions", () => {
    const inst = { account: { login: "oyueo-mm" }, repository_selection: "selected", permissions: { contents: "write", pull_requests: "write", workflows: "write", metadata: "read" } };
    expect(installationProblems(inst, [{ full_name: "oyueo-mm/mju-lost-found" }])).toEqual([]);
    expect(installationProblems({ ...inst, repository_selection: "all" }, [{ full_name: "oyueo-mm/mju-lost-found" }, { full_name: "oyueo-mm/x" }]).length).toBe(2);
    expect(installationProblems({ ...inst, permissions: { ...inst.permissions, administration: "write" } }, [{ full_name: "oyueo-mm/mju-lost-found" }])).toEqual(["extra permission administration=write"]);
  });
  it("environment: vercel branch only", () => {
    const env = { deployment_branch_policy: { protected_branches: false, custom_branch_policies: true } };
    expect(environmentProblems(env, { branch_policies: [{ name: "vercel", type: "branch" }] })).toEqual([]);
    expect(environmentProblems(env, { branch_policies: [{ name: "*", type: "branch" }] }).length).toBe(1);
    expect(environmentProblems(null, null)).toEqual(["environment automerge missing"]);
  });
  it("App JWT is RS256 with iss = app id and a 9-minute window", () => {
    const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048, privateKeyEncoding: { type: "pkcs8", format: "pem" }, publicKeyEncoding: { type: "spki", format: "pem" } });
    const jwt = appJwt(123, privateKey, 1_000_000);
    const [h, p, s] = jwt.split(".");
    expect(JSON.parse(Buffer.from(p, "base64url").toString())).toEqual({ iat: 999_940, exp: 1_000_540, iss: "123" });
    expect(createVerify("RSA-SHA256").update(`${h}.${p}`).verify(publicKey, Buffer.from(s, "base64url"))).toBe(true);
  });
});
