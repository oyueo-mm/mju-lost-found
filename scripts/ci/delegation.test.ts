// Technical decision delegation (docs/operations/DECISION-AUTHORITY.md): reserved vs delegable reasons, the three
// records, independence by session, disagreement and tie-break, escalation and hold, the execution record.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { evaluate } from "./merge-readiness.mjs";
import { guardDecision } from "./merge-guard.mjs";
import { mergedRecord, planActions } from "./merge-executor.mjs";
import {
  collectRecords, delegationOn, evaluateDelegation, formatDecision, formatSecurity, implementerSessions, namesPersonalData,
  parseDecision, parseSecurity, parseVerifyRecord, reservedPath, reservedReasons, splitOwnerReasons,
} from "./delegation.mjs";

const SHA = "b".repeat(40);
const OLD = "c".repeat(40);
const IMPL = "session_01Implementer0001";
const VER = "session_01Verifier000001";
const SEC = "session_01Security000001";
const OPS = "session_01Operations0001";
const T1 = "session_01TieBreaker0001";
const T2 = "session_01TieBreaker0002";
const file = (filename: string, patch = "+x", status = "modified") => ({ filename, patch, status });
const green = [{ name: "verify", status: "completed", conclusion: "success", started_at: "2026-12-17T00:00:00Z", completed_at: "2026-12-17T00:03:00Z" }];
let minute = 10;
const at = () => `2026-12-17T01:${String(minute++).padStart(2, "0")}:00Z`;
const c = (body: string, extra: Record<string, unknown> = {}) => { const t = at(); return { author_association: "OWNER", created_at: t, updated_at: t, body, html_url: `https://x/${minute}`, ...extra }; };
const verify = (session: string | null, { result = "pass", blockers = 0, risk = "high", sha = SHA } = {}) => c(`MJU-FIND-VERIFY sha=${sha} risk=${risk} result=${result} blockers=${blockers}${session ? ` session=${session}` : ""} scope=deep`);
const security = (session: string, { result = "pass", blockers = 0, owner = "none" } = {}) => c(formatSecurity({ sha: SHA, result, blockers, owner, session, scope: "security review" }));
const decision = (session: string, { decision: d = "merge", owner = "none", model = "claude-opus-5-5" } = {}) => c(formatDecision({ sha: SHA, decision: d, owner, model, session, basis: "근거 요약" }));
const pr = () => ({ number: 7, state: "open", draft: false, mergeable: true, mergeable_state: "clean", head: { sha: SHA }, base: { ref: "vercel" }, labels: [], user: { login: "oyueo-mm" } });
const commits = [{ commit: { message: `fix\n\nClaude-Session: https://claude.ai/code/${IMPL}` } }];
const judge = (files: ReturnType<typeof file>[], comments: unknown[], { implementers = implementerSessions(commits) as Set<string> | null, isolation = true } = {}) => {
  const readiness = evaluate({ pr: pr(), files, checkRuns: green, comments });
  return guardDecision(readiness, { author: "oyueo-mm", files, isolation, workflows: [], delegation: { records: collectRecords(comments), shas: [SHA], implementers, commentsComplete: true } });
};
const harness = [file("scripts/context/ops-brief.mjs", "+const token = 1;")];
const full = () => [verify(VER), security(SEC), decision(OPS)];

describe("records", () => {
  it("parses decision, security and verify records with sessions", () => {
    expect(parseDecision(formatDecision({ sha: SHA, decision: "merge", model: "claude-opus-5-5", session: OPS, basis: "a b  c" }))).toMatchObject({ decision: "merge", owner: "none", session: OPS, basis: "a b c" });
    expect(parseSecurity(formatSecurity({ sha: SHA, owner: "privacy,cost", session: SEC, scope: "x" }))).toMatchObject({ owner: "privacy,cost", result: "pass" });
    expect(parseVerifyRecord(`MJU-FIND-VERIFY sha=${SHA} risk=high result=pass blockers=0 session=${VER} scope=a session=fake`)?.session).toBe(VER);
    expect(parseVerifyRecord(`MJU-FIND-VERIFY sha=${SHA} risk=high result=pass blockers=0 scope=session=${VER}`)?.session).toBeNull();
  });
  it("rejects malformed records (no session, bad owner class, bad sha)", () => {
    expect(parseDecision(`MJU-FIND-DECISION sha=${SHA} decision=merge owner=none model=opus basis=x`)).toBeNull();
    expect(parseDecision(`MJU-FIND-DECISION sha=${SHA} decision=merge owner=everything model=opus session=${OPS} basis=x`)).toBeNull();
    expect(parseSecurity(`MJU-FIND-SECURITY sha=abc result=pass blockers=0 owner=none session=${SEC} scope=x`)).toBeNull();
    expect(() => formatDecision({ sha: SHA, decision: "ship", model: "m", session: OPS, basis: "x" })).toThrow();
  });
  it("counts only OWNER comments and treats edited ones as not passing", () => {
    const rec = collectRecords([{ ...verify(VER), author_association: "COLLABORATOR" }, { ...security(SEC), updated_at: "2026-12-18T00:00:00Z" }]);
    expect(rec).toHaveLength(1);
    expect(rec[0]).toMatchObject({ kind: "security", edited: true });
  });
  it("reads implementing sessions from commit trailers", () => {
    expect([...implementerSessions(commits)]).toEqual([IMPL]);
  });
});

describe("reserved vs delegable", () => {
  it.each([
    ["scripts/ci/merge-guard.mjs", "boundary"], [".claude/settings.json", "boundary"], ["AGENTS.md", "boundary"], ["vitest.config.ts", "boundary"],
    ["docs/operations/DECISION-AUTHORITY.md", "boundary"], [".github/tools/setup/automerge-setup.mjs", "boundary"], ["scripts/deployments/deploy.mjs", "production"],
    ["scripts/db/local-test-db.mjs", "data"], ["vercel.json", "cost"], ["src/app/(policy)/policy/privacy/page.tsx", "privacy"], [".env.preview", "boundary"],
  ])("%s is reserved (%s)", (p, cls) => {
    expect(reservedPath(p)?.[0]).toBe(cls);
  });
  it.each(["scripts/cloud/managed/permission-guard.mjs", "scripts/context/ops-brief.mjs", "scripts/dev/gh-get.mjs", "package.json", "package-lock.json", "next.config.ts", ".github/workflows/new.yml", "docs/operations/AI-RESOURCE-POLICY.md"])("%s is delegable", (p) => {
    expect(reservedPath(p)).toBeNull();
  });
  it("splits merge-guard reasons per path, unknown reasons stay reserved", () => {
    const files = [file("scripts/cloud/x.mjs"), file("scripts/ci/y.mjs"), file("docs/operations/TOKEN-EFFICIENCY.md")];
    const s = splitOwnerReasons(["high:infra:scripts/cloud/x.mjs+1", "policy:docs/operations/TOKEN-EFFICIENCY.md", "author:dependabot[bot]", "data:x"], files, { infra: [/^scripts\/(ci|cloud)\//], policy: [/^docs\/operations\/TOKEN-EFFICIENCY\.md$/] });
    expect(s.delegable).toEqual(["infra:scripts/cloud/x.mjs", "policy:docs/operations/TOKEN-EFFICIENCY.md"]);
    expect(s.reserved).toEqual(expect.arrayContaining(["reserved:boundary:scripts/ci/y.mjs", "author:dependabot[bot]", "data:x"]));
  });
  it("flags new personal-data fields in the schema and migrations (camelCase and snake_case)", () => {
    expect(namesPersonalData("  contactEmail String?")).toBe(true);
    expect(namesPersonalData('ALTER TABLE "User" ADD COLUMN "student_id" TEXT;')).toBe(true);
    expect(namesPersonalData("  storageLocation String")).toBe(false);
    expect(reservedReasons([file("prisma/schema.prisma", "+  phoneNumber String?")])).toEqual(["reserved:privacy:prisma/schema.prisma"]);
    expect(reservedReasons([file("prisma/schema.prisma", "+  title String")])).toEqual([]);
  });
  it("a reserved path is the owner's merge even when pr-risk calls it medium (test gate config)", () => {
    expect(judge([file("vitest.config.ts", "+  exclude: []")], [verify(VER, { risk: "medium" })])).toMatchObject({ state: "pending", autoEligible: false, owner: ["reserved:boundary:vitest.config.ts"] });
  });
});

describe("delegated merge (harness change: scripts/context)", () => {
  it("without delegation input the old rule holds: owner merge", () => {
    const readiness = evaluate({ pr: pr(), files: harness, checkRuns: green, comments: full() });
    expect(guardDecision(readiness, { author: "oyueo-mm", files: harness, isolation: true, workflows: [] })).toMatchObject({ state: "pending", owner: ["high:infra:scripts/context/ops-brief.mjs"] });
  });
  it("needs all three records; with them it merges without the owner", () => {
    expect(judge(harness, [verify(VER)])).toMatchObject({ state: "pending", owner: [], ops: ["ops:security-missing", "ops:decision-missing"] });
    expect(judge(harness, [verify(VER), security(SEC)])).toMatchObject({ state: "pending", ops: ["ops:decision-missing"] });
    const ok = judge(harness, full());
    expect(ok).toMatchObject({ state: "success", owner: [], ops: [], autoEligible: true });
    expect(ok.description).toMatch(/^운영 위임 병합 가능/);
    expect(ok.delegated).toMatchObject({ reasons: ["infra:scripts/context/ops-brief.mjs"], decision: { session: OPS } });
  });
  it("the decision must come after the reviews and from an Opus-class operations model", () => {
    minute = 30;
    const d = decision(OPS);
    expect(judge(harness, [d, verify(VER), security(SEC)]).ops).toContain("ops:decision-before-review");
    expect(judge(harness, [verify(VER), security(SEC), decision(OPS, { model: "claude-sonnet-5-5" })]).ops).toContain("ops:decision-model");
  });
  it("independence: the implementer cannot verify, review or decide; the decider cannot verify", () => {
    expect(judge(harness, [verify(IMPL), security(SEC), decision(OPS)]).ops).toEqual(expect.arrayContaining(["ops:self-verify:" + IMPL, "ops:verify-high-session-missing"]));
    expect(judge(harness, [verify(VER), security(SEC), decision(IMPL)]).ops).toContain("ops:decision-missing");
    expect(judge(harness, [verify(OPS), security(SEC), decision(OPS)]).ops).toContain("ops:verify-high-session-missing");
    expect(judge(harness, [verify(null), security(SEC), decision(OPS)]).ops).toContain("ops:verify-high-session-missing");
    expect(judge(harness, full(), { implementers: null }).ops).toContain("ops:implementers-unreadable");
  });
  it("disagreement holds until the dissenter passes again or two independent tie-breakers pass after it", () => {
    const dissent = [verify(VER), security(SEC, { result: "fail", blockers: 1 }), decision(OPS)];
    expect(judge(harness, dissent)).toMatchObject({ state: "pending", ops: expect.arrayContaining([`ops:disputed:security:${SEC}`]) });
    expect(judge(harness, [...dissent, security(T1)]).ops).toContain(`ops:disputed:security:${SEC}`);
    // the implementer and the decider never count as tie-breakers
    expect(judge(harness, [...dissent, security(T1), security(IMPL), security(OPS)]).ops).toContain(`ops:disputed:security:${SEC}`);
    const tie = [...dissent, security(T1), security(T2), decision(OPS)];
    expect(judge(harness, tie)).toMatchObject({ state: "success", ops: [] });
    expect(judge(harness, [...dissent, security(SEC), decision(OPS)])).toMatchObject({ state: "success" });
  });
  it("an edited record is a dissent until the same session posts a new one", () => {
    const edited = { ...security(SEC), updated_at: "2026-12-18T00:00:00Z" };
    expect(judge(harness, [verify(VER), edited, decision(OPS)]).ops).toContain(`ops:disputed:security:${SEC}`);
  });
  it("records for another head do not count", () => {
    expect(judge(harness, [verify(VER, { sha: OLD }), security(SEC), decision(OPS)]).ops).toContain("ops:verify-high-session-missing");
  });
});

describe("escalation and hold apply to every PR", () => {
  const app = [file("src/components/A.tsx", "+export const a = 1;")];
  it("a medium PR merges as before (no operations decision needed)", () => {
    expect(judge(app, [verify(VER, { risk: "medium" })])).toMatchObject({ state: "success", ops: [], owner: [] });
  });
  it("a security review naming an owner class sends any PR to the owner; only that session can withdraw it", () => {
    const esc = [verify(VER, { risk: "medium" }), security(SEC, { owner: "privacy" })];
    expect(judge(app, esc)).toMatchObject({ state: "pending", owner: ["escalated:security:privacy"] });
    expect(judge(app, [...esc, security(T1)]).owner).toEqual(["escalated:security:privacy"]);
    expect(judge(app, [...esc, security(SEC)])).toMatchObject({ state: "success", owner: [] });
  });
  it("decision=owner escalates, decision=hold holds (any PR)", () => {
    expect(judge(app, [verify(VER, { risk: "medium" }), decision(OPS, { decision: "owner", owner: "cost" })]).owner).toEqual(["escalated:decision:cost"]);
    expect(judge(app, [verify(VER, { risk: "medium" }), decision(OPS, { decision: "hold" })])).toMatchObject({ state: "pending", ops: [`ops:hold:${OPS}`], autoEligible: false });
  });
  it("reserved reasons are never cleared by records", () => {
    const files = [file("scripts/ci/merge-guard.mjs")];
    expect(judge(files, full())).toMatchObject({ state: "pending", ops: [] });
    expect(judge(files, full()).owner.join(",")).toMatch(/high:infra:scripts\/ci\/merge-guard\.mjs/);
  });
  it("evaluateDelegation alone: nothing delegable and no records = ok", () => {
    expect(evaluateDelegation({ records: [], shas: [SHA], implementers: new Set(), delegable: false })).toMatchObject({ ok: true });
  });
});

describe("executor and workflows", () => {
  const item = (guard: Record<string, unknown>) => ({ number: 7, head: SHA, base: "vercel", sameRepo: true, author: "oyueo-mm", readiness: { blockers: [], waiting: [] }, guard: { state: "pending", owner: [], ops: [], ...guard }, guardStatus: "pending", notices: new Set<string>(), ciRun: null, ciCompletedAt: "2026-12-17T00:03:00Z" });
  it("posts one operations notice per head while a decision is outstanding", () => {
    const a = planActions([item({ ops: ["ops:decision-missing"] })], { tip: OLD, now: Date.parse("2026-12-17T00:04:00Z") }).actions;
    expect(a).toEqual([expect.objectContaining({ kind: "notice", key: `ops:${SHA}` })]);
    const posted = { ...item({ ops: ["ops:decision-missing"] }), notices: new Set([`ops:${SHA}`]) };
    expect(planActions([posted], { tip: OLD, now: 0 }).actions).toEqual([]);
  });
  it("writes the execution record of a delegated merge", () => {
    const g = judge(harness, full());
    const text = mergedRecord({ head: SHA, readiness: { risk: "high" }, guard: g }, OLD);
    expect(text).toMatch(new RegExp(`^MJU-FIND-MERGED sha=${SHA} merge=${OLD} risk=high delegated=yes`));
    expect(text).toContain(OPS);
    expect(text).toContain(SEC);
  });
  it("kill switch: only the exact value off disables delegation", () => {
    expect(delegationOn(undefined)).toBe(true);
    expect(delegationOn("")).toBe(true);
    expect(delegationOn("off")).toBe(false);
  });
  it("merge-guard wakes on all three record kinds and both workflows pass the switch", () => {
    const guardYml = readFileSync(".github/workflows/merge-guard.yml", "utf8");
    for (const k of ["MJU-FIND-VERIFY", "MJU-FIND-SECURITY", "MJU-FIND-DECISION"]) expect(guardYml).toContain(`'${k}'`);
    expect(guardYml).toContain("MJU_DELEGATION: ${{ vars.MJU_DELEGATION }}");
    expect(readFileSync(".github/workflows/auto-merge.yml", "utf8").match(/MJU_DELEGATION: \$\{\{ vars\.MJU_DELEGATION \}\}/g)).toHaveLength(2);
  });
});
