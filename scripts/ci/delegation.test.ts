// Technical decision delegation (docs/operations/DECISION-AUTHORITY.md): reserved vs delegable reasons, the three
// records, independence by session, disagreement and tie-break, escalation and hold, the execution record.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { evaluate } from "./merge-readiness.mjs";
import { classifyRisk } from "./pr-risk.mjs";
import { guardDecision } from "./merge-guard.mjs";
import { mergedRecord, planActions } from "./merge-executor.mjs";
import { awaitsOwnerOnly } from "./hardening.mjs";
import {
  collectRecords, delegationOn, evaluateDelegation, formatDecision, formatSecurity, implementerSessions, lockfileIssues, manifestIssues,
  namesPersonalData, parseDecision, parseSecurity, parseVerifyRecord, privacyReviewReasons, reservedPath, reservedReasons, splitOwnerReasons,
  unattributedCommits,
} from "./delegation.mjs";
import { PROTECTED_WORKFLOWS } from "./workflow-audit.mjs";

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
// ISO times that keep sorting correctly past 59 minutes (records are ordered by created_at strings)
const at = () => new Date(Date.parse("2026-12-17T01:00:00Z") + 60000 * minute++).toISOString().replace(".000Z", "Z");
const c = (body: string, extra: Record<string, unknown> = {}) => { const t = at(); return { author_association: "OWNER", created_at: t, updated_at: t, body, html_url: `https://x/${minute}`, ...extra }; };
const verify = (session: string | null, { result = "pass", blockers = 0, risk = "high", sha = SHA } = {}) => c(`MJU-FIND-VERIFY sha=${sha} risk=${risk} result=${result} blockers=${blockers}${session ? ` session=${session}` : ""} scope=deep`);
const security = (session: string, { result = "pass", blockers = 0, owner = "none", scope = "security review" } = {}) => c(formatSecurity({ sha: SHA, result, blockers, owner, session, scope }));
const decision = (session: string, { decision: d = "merge", owner = "none", model = "claude-opus-5-5" } = {}) => c(formatDecision({ sha: SHA, decision: d, owner, model, session, basis: "근거 요약" }));
const pr = () => ({ number: 7, state: "open", draft: false, mergeable: true, mergeable_state: "clean", head: { sha: SHA }, base: { ref: "vercel" }, labels: [], user: { login: "oyueo-mm" } });
const commits = [{ commit: { message: `fix\n\nClaude-Session: https://claude.ai/code/${IMPL}` } }];
const judge = (files: ReturnType<typeof file>[], comments: unknown[], { implementers = implementerSessions(commits) as Set<string> | null, isolation = true, unattributed = 0, dependencies = [] as string[] } = {}) => {
  const readiness = evaluate({ pr: pr(), files, checkRuns: green, comments });
  return guardDecision(readiness, { author: "oyueo-mm", files, isolation, workflows: [], delegation: { records: collectRecords(comments), shas: [SHA], implementers, unattributed, dependencies, commentsComplete: true } });
};
const harness = [file("scripts/cloud/permissions/approval-rate.mjs", "+const token = 1;")];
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
    ["scripts/db/local-test-db.mjs", "data"], ["vercel.json", "cost"], [".env.preview", "boundary"],
    // 2026-12-17 재조정: scripts/ci 는 허용 목록(읽기 전용 보고 도구) 밖 전부, 새 파일도 예약(fail-closed)
    ["scripts/ci/verify.sh", "boundary"], ["scripts/ci/merge-watch.mjs", "boundary"], ["scripts/ci/boundary.test.ts", "boundary"], ["scripts/ci/new-tool.mjs", "boundary"],
    ["scripts/ci/ci-digest.mjs.bak", "boundary"], ["scripts/ci/ci-digest.mjs/../verify.sh", "boundary"], [".github/CODEOWNERS", "boundary"],
    // 실제로 막는 관리 설정(deny·ask·autoMode)은 예약(독립 검증 B2)
    ["scripts/cloud/managed/managed-settings.json", "boundary"],
  ])("%s is reserved (%s)", (p, cls) => {
    expect(reservedPath(p)?.[0]).toBe(cls);
  });
  // 재검증 차단 2(2026-12-17): 가드가 확인 없이 실행하는 코드(관리 하네스·자동 실행 스크립트와 그 import)는 예약
  it.each([["scripts/cloud/managed/permission-guard.mjs"], ["scripts/cloud/managed/session-init.sh"], ["scripts/dev/gh-get.mjs"], ["scripts/context/task-state.mjs"],
    ["scripts/ci/ci-digest.mjs"], ["scripts/ci/pr-events.mjs"], ["scripts/cloud/bootstrap.mjs"], ["scripts/cloud/session-start.sh"], ["scripts/cloud/permissions/harness.mjs"],
    // 3차 재검증: 세션이 일상적으로 실행하는 도구·설정(프록시가 소유자 자격 증명을 붙임)
    ["scripts/context/ops-brief.mjs"], ["scripts/dev/other-tool.mjs"], ["scripts/ci/decision.mjs"], ["next.config.ts"],
    // Setup script(root로 실행)·PC 설치본: 소유자가 커밋 단위로 승인하지만 내용을 검토하지 않으므로 예약
    ["scripts/cloud/env-setup.sh"], ["scripts/cloud/setup.sh"], ["scripts/cloud/setup-loader.sh"], ["scripts/cloud/windows/install-managed.ps1"], ["scripts/cloud/windows/managed-settings.windows.json"]])("%s runs in sessions: reserved", (p) => {
    expect(reservedPath(p)?.[0]).toBe("boundary");
  });
  it.each(["scripts/cloud/permissions/workflow-corpus.mjs", "scripts/cloud/permissions/approval-rate.mjs", "scripts/cloud/permissionGuard.test.ts", "package.json", "package-lock.json", ".github/workflows/new.yml", "docs/operations/AI-RESOURCE-POLICY.md",
    ".github/dependabot.yml", "src/app/(policy)/policy/privacy/page.tsx", "src/app/(auth)/privacy-consent/consentText.ts"])("%s is delegable", (p) => {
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
    expect(reservedReasons([file("prisma/schema.prisma", "+  phoneNumber String?")])).toEqual([]);
    expect(privacyReviewReasons([file("prisma/schema.prisma", "+  phoneNumber String?")])).toEqual(["privacy-review:field:prisma/schema.prisma"]);
    expect(privacyReviewReasons([file("prisma/schema.prisma", "+  phoneNumber String?"), file("src/app/(policy)/policy/privacy/page.tsx")])).toEqual(["privacy-review:field:prisma/schema.prisma", "privacy-review:src/app/(policy)/policy/privacy/page.tsx", "reserved:privacy:field+policy:prisma/schema.prisma"]);
    expect(privacyReviewReasons([file("prisma/schema.prisma", "+  title String")])).toEqual([]);
    expect(privacyReviewReasons([{ filename: "prisma/schema.prisma", status: "modified" }])).toEqual(["privacy-review:unreadable:prisma/schema.prisma"]);
  });
  it("a reserved path is the owner's merge even when pr-risk calls it medium (test gate config)", () => {
    expect(judge([file("vitest.config.ts", "+  exclude: []")], [verify(VER, { risk: "medium" })])).toMatchObject({ state: "pending", autoEligible: false, owner: ["reserved:boundary:vitest.config.ts"] });
  });
});

describe("delegated merge (harness change: scripts/context)", () => {
  it("without delegation input the old rule holds: owner merge", () => {
    const readiness = evaluate({ pr: pr(), files: harness, checkRuns: green, comments: full() });
    expect(guardDecision(readiness, { author: "oyueo-mm", files: harness, isolation: true, workflows: [] })).toMatchObject({ state: "pending", owner: ["high:infra:scripts/cloud/permissions/approval-rate.mjs"] });
  });
  it("needs all three records; with them it merges without the owner", () => {
    expect(judge(harness, [verify(VER)])).toMatchObject({ state: "pending", owner: [], ops: ["ops:security-missing", "ops:decision-missing"] });
    expect(judge(harness, [verify(VER), security(SEC)])).toMatchObject({ state: "pending", ops: ["ops:decision-missing"] });
    const ok = judge(harness, full());
    expect(ok).toMatchObject({ state: "success", owner: [], ops: [], autoEligible: true });
    expect(ok.description).toMatch(/^운영 위임 병합 가능/);
    expect(ok.delegated).toMatchObject({ reasons: ["infra:scripts/cloud/permissions/approval-rate.mjs"], decision: { session: OPS } });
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

describe("privacy documents and personal-data fields (owner guideline 10장: routine revisions delegated)", () => {
  const page = [file("src/app/(policy)/policy/privacy/page.tsx", "+<p>보관 기간 안내 문구 수정</p>")];
  const field = [file("prisma/schema.prisma", "+  contactEmail String?")];
  const routine = (scope: string) => [verify(VER), security(SEC, { scope }), decision(OPS)];
  it("a policy page revision never auto-merges and never goes to the owner by path; it clears with the reviewer's attestation", () => {
    const none = judge(page, [verify(VER, { risk: "medium" })]);
    expect(none).toMatchObject({ state: "pending", owner: [] });
    expect(none.ops).toEqual(expect.arrayContaining(["ops:security-missing", "ops:decision-missing"]));
    expect(judge(page, full()).ops).toEqual(["ops:attest-missing:privacy=routine"]);
    expect(judge(page, routine("privacy=routine wording only"))).toMatchObject({ state: "success", owner: [], ops: [] });
  });
  it("a new personal-data field needs the reviewer's word that the CURRENT policy already covers it", () => {
    expect(judge(field, routine("privacy=routine")).ops).toEqual(["ops:attest-missing:privacy-policy=covered"]);
    expect(judge(field, routine("privacy=routine privacy-policy=covered (stated item 3)"))).toMatchObject({ state: "success" });
  });
  it("a new field together with a policy change is a collection expansion: the owner's whatever the records say (re-verification blocker 1)", () => {
    const expansion = [file("prisma/schema.prisma", "+  phoneNumber String?"), file("prisma/migrations/20261217000000_phone/migration.sql", '+ALTER TABLE "User" ADD COLUMN "phoneNumber" TEXT;'), file("src/app/(policy)/policy/privacy/page.tsx", "+<li>휴대전화 번호</li>")];
    const g = judge(expansion, routine("privacy=routine privacy-policy=covered"));
    expect(g).toMatchObject({ state: "pending", delegated: null });
    expect(g.owner).toEqual(expect.arrayContaining(["reserved:privacy:field+policy:prisma/schema.prisma", "reserved:privacy:field+policy:prisma/migrations/20261217000000_phone/migration.sql"]));
  });
  it("a substantive expansion goes to the owner through the reviewer (owner=privacy), not through the path", () => {
    expect(judge(page, [verify(VER), security(SEC, { owner: "privacy", scope: "new purpose" })]).owner).toEqual(["escalated:security:privacy"]);
  });
  it("regression #157: once escalated, missing delegation records no longer hide the PR from the owner's approval request", () => {
    const g = judge(page, [verify(VER), security(SEC, { owner: "privacy", scope: "new purpose" })]);
    expect(g).toMatchObject({ state: "pending", owner: ["escalated:security:privacy"], ops: [], delegated: null, autoEligible: false });
    expect(awaitsOwnerOnly(g, { blockers: [], waiting: [] })).toBe(true);
    // escalated by a decision: the decision's model and the attestation no longer matter, the security review still does
    expect(judge(page, [verify(VER), security(SEC), decision(OPS, { decision: "owner", owner: "privacy", model: "claude-sonnet-5-6" })]).ops).toEqual([]);
  });
  it("regression PR 158 verification: an escalation never skips the independent security review of the current head", () => {
    // A: the implementer escalates with a decision and no security review exists anywhere
    const a = judge(page, [verify(VER), decision(IMPL, { decision: "owner", owner: "privacy" })]);
    expect(a.owner).toEqual(["escalated:decision:privacy"]);
    expect(a.ops).toEqual(["ops:security-missing"]);
    expect(awaitsOwnerOnly(a, { blockers: [], waiting: [] })).toBe(false);
    // B: only an older head was reviewed (the escalation stands across pushes, the review does not)
    const old = c(formatSecurity({ sha: OLD, result: "pass", blockers: 0, owner: "privacy", session: SEC, scope: "x" }));
    const b = judge(page, [old, verify(VER)]);
    expect(b.owner).toEqual(["escalated:security:privacy"]);
    expect(b.ops).toEqual(["ops:security-missing"]);
    // a failing or implementer's own security review does not count either
    expect(judge(page, [verify(VER), decision(OPS, { decision: "owner", owner: "privacy" }), security(IMPL)]).ops).toEqual(expect.arrayContaining(["ops:security-missing"]));
    expect(judge(page, [verify(VER), decision(OPS, { decision: "owner", owner: "privacy" }), security(SEC, { result: "fail", blockers: 1 })]).ops).toEqual(expect.arrayContaining(["ops:security-missing"]));
  });
  it("regression #157: holds, disputes and self-verification still keep an escalated PR from the owner", () => {
    const esc = [verify(VER), security(SEC, { owner: "privacy" })];
    expect(judge(page, [...esc, decision(OPS, { decision: "hold" })]).ops).toEqual([`ops:hold:${OPS}`]);
    expect(judge(page, [...esc, verify(IMPL)]).ops).toEqual(expect.arrayContaining([`ops:self-verify:${IMPL}`]));
    expect(judge(page, [...esc, verify(T1, { result: "fail", blockers: 1 })]).ops.join(",")).toMatch(/ops:disputed:verify/);
    expect(judge(page, esc, { implementers: null }).ops).toEqual(["ops:implementers-unreadable"]);
    for (const p of [[...esc, decision(OPS, { decision: "hold" })], [...esc, verify(IMPL)]]) expect(awaitsOwnerOnly(judge(page, p), { blockers: [], waiting: [] })).toBe(false);
  });
  it("with delegation off the old rule holds: the owner merges privacy documents", () => {
    const readiness = evaluate({ pr: pr(), files: page, checkRuns: green, comments: [] });
    expect(guardDecision(readiness, { author: "oyueo-mm", files: page, isolation: true, workflows: [] }).owner).toEqual(["privacy-review:src/app/(policy)/policy/privacy/page.tsx"]);
  });
  it("an ordinary feature PR is untouched (no privacy review, merges as before)", () => {
    expect(judge([file("src/components/List.tsx", "+const address = useMemo(...)")], [verify(VER, { risk: "medium" })])).toMatchObject({ state: "success", owner: [], ops: [] });
  });
});

describe("regression: bypass attempts and misjudgments (owner guideline 4장, independent verification 2026-12-17)", () => {
  it("B1: with Preview isolation off (or unreadable) reserved paths and high app changes stay the owner's", () => {
    for (const p of ["scripts/ci/delegation.mjs", ".claude/settings.json", "scripts/deployments/deploy.mjs", "scripts/db/x.mjs", "vercel.json", ".env.local", "src/lib/db/accessPolicy.mjs"]) {
      const g = judge([file(p)], full(), { isolation: false });
      expect(g.state, p).toBe("pending");
      expect(g.delegated, p).toBeNull();
      expect(g.owner.length, p).toBeGreaterThan(0);
    }
    expect(judge(harness, full(), { isolation: false })).toMatchObject({ state: "pending", owner: ["high"], delegated: null });
  });
  it("renaming a reserved file into a delegable folder (previous_filename) or deleting it stays reserved", () => {
    const moved = { filename: "scripts/context/guard.mjs", previous_filename: "scripts/ci/merge-guard.mjs", patch: "", status: "renamed" };
    expect(judge([moved], full()).owner).toEqual(expect.arrayContaining(["reserved:boundary:scripts/ci/merge-guard.mjs"]));
    expect(judge([file("scripts/ci/boundary.test.ts", "-x", "removed")], full()).owner.join(",")).toMatch(/reserved:boundary:scripts\/ci\/boundary\.test\.ts/);
  });
  it("commits without a session trailer: the implementer is unknown, so nothing is independent", () => {
    expect(unattributedCommits([{ parents: [{}], commit: { message: "x" } }, { parents: [{}, {}], commit: { message: "Merge" } }, ...commits.map((x) => ({ ...x, parents: [{}] }))])).toBe(1);
    expect(judge(harness, full(), { unattributed: 1 }).ops).toContain("ops:implementers-unknown");
  });
  it("a dissent that does not parse, or a failing verification without session=, holds the delegated path", () => {
    const before = full();
    const bad = c(`MJU-FIND-SECURITY sha=${SHA} result=fail blockers=1 owner=none scope=no session`);
    expect(judge(harness, [...before, bad]).ops).toContain("ops:malformed-record:security");
    // a valid security record posted after it resolves it
    expect(judge(harness, [bad, ...full()])).toMatchObject({ state: "success" });
    expect(judge(harness, [...full(), verify(null, { result: "fail", blockers: 1 })]).ops).toContain("ops:disputed:verify:no-session");
  });
  it("an escalation or a hold survives a push until the same session withdraws it", () => {
    const old = [c(formatSecurity({ sha: OLD, owner: "privacy", session: T2, scope: "x" })), c(formatDecision({ sha: OLD, decision: "hold", model: "claude-opus-5-5", session: T1, basis: "x" }))];
    const g = judge(harness, [...old, ...full()]);
    expect(g.owner).toEqual(["escalated:security:privacy"]);
    expect(judge(harness, [old[1], ...full()]).ops).toEqual([`ops:hold:${T1}`]);
    expect(judge(harness, [old[1], verify(VER), security(SEC), decision(T1), decision(OPS)])).toMatchObject({ state: "success" });
    // a hold outlives its session only until two further independent sessions decide merge after it
    expect(judge(harness, [old[1], verify(VER), security(SEC), decision(OPS)]).ops).toEqual([`ops:hold:${T1}`]);
    expect(judge(harness, [old[1], verify(VER), security(SEC), decision(T2), decision(OPS)])).toMatchObject({ state: "success" });
    expect(judge(harness, [old[1], verify(VER), security(SEC), decision(IMPL), decision(OPS)]).ops).toEqual([`ops:hold:${T1}`]);
  });
  it("dependencies: registry versions are delegable; scripts, overrides, other sources and lockfile problems are the owner's", () => {
    const deps = [file("package.json", '-    "next": "16.0.1",\n+    "next": "16.0.2",\n+    "zod": "^4.1.0",'), file("package-lock.json", "+x")];
    expect(manifestIssues(deps)).toEqual([]);
    expect(judge(deps, full())).toMatchObject({ state: "success" });
    expect(manifestIssues([file("package.json", '+    "postinstall": "node x.js",')])).toEqual(["manifest-change:postinstall"]);
    expect(manifestIssues([file("package.json", '+  "overrides": {')])).toEqual(["manifest-section:overrides"]);
    expect(manifestIssues([file("package.json", '+    "vitest": "npm:not-vitest@1.0.0",')])).toEqual(["manifest-change:vitest"]);
    expect(manifestIssues([file("package.json", '+    "x": "github:someone/x",')])).toEqual(["manifest-change:x"]);
    // allowScripts (install scripts): a version bump of an allowed package is routine (#119 prisma 7.10.0 → 7.10.1), a new one is not
    expect(manifestIssues([file("package.json", '-    "prisma@7.10.0": true,\n+    "prisma@7.10.1": true,\n-    "@prisma/engines@7.10.0": true,\n+    "@prisma/engines@7.10.1": true,')])).toEqual([]);
    expect(manifestIssues([file("package.json", '+    "evil-pkg@1.0.0": true,')])).toEqual(["manifest-allow-scripts:evil-pkg"]);
    expect(classifyRisk([file("src/lib/search/query.test.ts", '+  execFileSync("gh", ["api", "-X", "PUT", "repos/o/r/pulls/1/merge"]);')]).risk).toBe("high");
    expect(classifyRisk([file("src/lib/search/query.test.ts", "+  await fetch(url);")]).risk).toBe("high");
    expect(classifyRisk([file("src/lib/search/query.test.ts", "+  expect(parse(q)).toEqual([]);")]).risk).toBe("medium"); // 2026-12-17: test code is never low (heuristic SESSION_EXEC, HARDENING.md)
    expect(manifestIssues([file("package.json", '-    "sharp@0.35.4": false,\n+    "sharp@0.35.5": true,')])).toEqual(["manifest-allow-scripts:sharp"]);
    expect(judge([file("package.json", '+    "lint": "true",')], full()).owner).toContain("reserved:boundary:dependency:manifest-change:lint");
    expect(judge(deps, full(), { dependencies: ["lockfile-source:node_modules/x"] }).owner).toContain("reserved:boundary:dependency:lockfile-source:node_modules/x");
    const lock = (p: Record<string, unknown>) => JSON.stringify({ lockfileVersion: 3, packages: { "": {}, ...p } });
    expect(lockfileIssues(lock({ "node_modules/a": { resolved: "https://registry.npmjs.org/a/-/a-1.0.0.tgz", integrity: "sha512-x" } }))).toEqual([]);
    expect(lockfileIssues(lock({ "node_modules/a": { resolved: "https://evil.example/a.tgz", integrity: "sha512-x" } }))).toEqual(["lockfile-source:node_modules/a"]);
    expect(lockfileIssues(lock({ "node_modules/a": { resolved: "https://registry.npmjs.org/a/-/a-1.0.0.tgz" } }))).toEqual(["lockfile-integrity:node_modules/a"]);
    expect(lockfileIssues("{")).toEqual(["lockfile-unparsable"]);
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

// 2026-12-17 결정 D (HARDENING.md): with every session command offline in the sandbox (MJU_SESSION_SANDBOX=on, set by the
// owner's hardening setup after the Setup script) the code a session runs without a prompt no longer reaches the
// owner's credentials, so those entries are delegable again. Policy, the guard, the gates and the sandbox itself stay reserved.
describe("session sandbox lift", () => {
  const env = (o: Record<string, string>) => o as unknown as NodeJS.ProcessEnv;
  const on = env({ MJU_SESSION_SANDBOX: "on" });
  it("lifts only the session-run tools; the sandbox, guard, gates and workflows stay reserved", () => {
    for (const p of ["scripts/context/ops-brief.mjs", "scripts/context/new-tool.mjs", "scripts/dev/new-helper.mjs"]) {
      expect(reservedPath(p, env({})), p).not.toBeNull();
      expect(reservedPath(p, on), p).toBeNull();
    }
    // the owner's PC has no sandbox: what its guard runs without a prompt stays reserved (2026-12-17 final verification B2)
    for (const p of ["scripts/dev/gh-get.mjs", "scripts/context/task-state.mjs", "scripts/context/token-usage.mjs", "next.config.ts", "scripts/cloud/bootstrap.mjs",
      "scripts/cloud/build-env-setup.mjs", "scripts/cloud/permissions/harness.mjs", "scripts/cloud/permissions/prompt-count.mjs"])
      expect(reservedPath(p, on), p).not.toBeNull();
    for (const p of ["scripts/cloud/managed/mju-broker.mjs", "scripts/cloud/managed/mju-sandbox.sh", "scripts/cloud/managed/mju-shell.sh", "scripts/cloud/managed/netbin/gh",
      "scripts/cloud/managed/permission-guard.mjs", "scripts/cloud/env-setup.sh", "scripts/cloud/session-start.sh", "scripts/ci/verify.sh", "scripts/ci/hardening.mjs",
      ".github/tools/setup/hardening-setup.mjs", ".claude/settings.json", "AGENTS.md", "vercel.json"])
      expect(reservedPath(p, on), p).not.toBeNull();
    // the hardening workflows are protected (owner merge) through the workflow audit, like auto-merge.yml
    for (const w of ["owner-approval.yml", "integrity-watch.yml", "auto-merge.yml", "merge-guard.yml"]) expect(PROTECTED_WORKFLOWS.has(`.github/workflows/${w}`), w).toBe(true);
    expect(reservedPath("scripts/context/task-state.mjs", env({ MJU_SESSION_SANDBOX: "yes" }))).not.toBeNull(); // only the exact switch
  });
  it("the workflows that judge delegation read the switch", () => {
    for (const w of ["merge-guard.yml", "auto-merge.yml", "owner-approval.yml"])
      expect(readFileSync(`.github/workflows/${w}`, "utf8"), w).toContain("MJU_SESSION_SANDBOX: ${{ vars.MJU_SESSION_SANDBOX }}");
  });
});
