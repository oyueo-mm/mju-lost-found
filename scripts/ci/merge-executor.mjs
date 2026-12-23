#!/usr/bin/env node
/**
 * Auto-merge executor for MJU Find (docs/operations/AUTO-MERGE.md 9장, 2026-12-16 owner policy).
 *
 * Runs ONLY in .github/workflows/auto-merge.yml, with vercel's copy of this file (never a PR's). It replaces the
 * agent's "switch GitHub auto-merge on at the right moment" step, which failed in two ways: GitHub refuses to switch
 * auto-merge on for a PR that is already mergeable (422 "clean status"), and GitHub sometimes never acted on a PR whose
 * auto-merge was on (#77). Here the decision is re-made from GitHub's current state on every run and the merge itself
 * is a REST merge pinned to the evaluated head SHA, made with a GitHub App token so the vercel push workflows (CI →
 * Preview) start as for any other merge. The App is not a ruleset bypass actor: GitHub still requires PR + `verify` +
 * `merge-guard` on every merge.
 *
 * One run, in this order (each step bounded, every write logged to the job summary):
 *   1. retarget   a stacked PR whose base branch is now fully contained in vercel → base vercel
 *   2. notices    once per head: conflict with vercel; medium/high waiting > 60 min for a verification record
 *   3. CI re-run  a cancelled / timed-out FIRST attempt of `verify` on the current head (never a real failure)
 *   4. merge      the first PR of the merge queue (merge-queue.planQueue) whose merge-guard decision is success:
 *                   - head already contains the vercel tip → merge (the tested tree is the merged tree)
 *                   - otherwise → ci.yml merge-test (head merged onto the CURRENT tip, full quality gate); merge only
 *                     after it passed for exactly this head and this tip. A failed merge-test posts a notice and the
 *                     queue moves on; a running one makes the executor wait (one at a time, no CI storm).
 *      After a merge the run re-reads everything (the tip moved) and continues, at most MAX_MERGES per run.
 * Owner-merge PRs (merge-guard owner reasons: policy, infrastructure, protected workflows, irreversible data changes,
 * other authors, task-record approvals) are never touched.
 *
 * Usage: node scripts/ci/merge-executor.mjs [--apply] [--repo owner/name]
 *   Writes only with --apply AND MJU_AUTOMERGE=on AND MJU_MERGE_TOKEN set AND the vercel rules still requiring
 *   `verify` and `merge-guard`. Otherwise prints the plan (dry run).
 */
import { appendFileSync } from "node:fs";
import { evaluate } from "./merge-readiness.mjs";
import { AUTO_AUTHORS, guardDecision, loadApprovalChanges, loadWorkflowAudit, readIsolation } from "./merge-guard.mjs";
import { planQueue } from "./merge-queue.mjs";
import { delegationOn, loadDelegationInput } from "./delegation.mjs";
import { appGuardStatus, applyFailed, appStatusChanged, approvalRequested, awaitsOwnerOnly, failedApprovalCandidate, clearRequestedSince, freezeUnchanged, frozenState, integrityFindings, ownerApprovedRun, ownerOnlyGap, RECHECKABLE_FINDING, recheckableFreeze, rulesProblems, withOwnerApproval } from "./hardening.mjs";
import { resolvePr, WATCH_BOT } from "./integrity-watch.mjs";

/** Hardening switch (HARDENING.md): the App posts the required merge-guard and owner approvals go through the environment. */
export const appSource = (env = process.env) => env.MJU_GUARD_SOURCE === "app" && Boolean(env.MJU_AUTOMERGE_BOT_LOGIN);

export const BASE = "vercel";
export const GUARD_CONTEXT = "merge-guard";
export const MAX_MERGES = 3;
export const VERIFY_NUDGE_MIN = 60;
export const RERUN_CONCLUSIONS = new Set(["cancelled", "timed_out"]);
/**
 * A merge-test dispatched by this job runs under GITHUB_TOKEN, and GitHub starts no workflow for events of such a run:
 * its completion does NOT wake auto-merge.yml through workflow_run (measured 2026-12-16, #77: run 49764424782 finished
 * success and no Auto merge run followed). So the job that dispatched it waits for its check here, bounded, and then
 * continues the queue; the 30-minute schedule stays the fallback. GitHub-hosted minutes are free on a public repository.
 */
export const MERGE_TEST_WAIT_MIN = 25;
export const MERGE_TEST_POLL_SEC = 30;
/** Wall-clock budget of one applying run: the App installation token it merges with expires after 60 minutes. */
export const RUN_BUDGET_MIN = 50;
export const mergeTestName = (n, head) => `merge-test #${n} head=${head}`;
export const noticeMarker = (key) => `<!-- mju-automerge:${key} -->`;

/** Pure: notice keys already posted on a PR (hidden markers in comments). */
export function postedNotices(comments) {
  const out = new Set();
  for (const c of comments ?? []) for (const m of String(c.body ?? "").matchAll(/<!-- mju-automerge:([a-z-]+:[0-9a-f:]+) -->/g)) out.add(m[1]);
  return out;
}

const TEXT = {
  conflict: "자동 병합 대기: `vercel`과 충돌합니다. 작성 스레드가 `vercel`을 병합해 충돌을 해결하면 다시 판정합니다(PR 자체 변경이 바뀌면 재검증 필요).",
  verify: "자동 병합 대기: CI는 통과했지만 이 HEAD의 독립 검증 기록(`MJU-FIND-VERIFY`)이 없거나 낡았거나 위험도가 낮습니다.",
  "merge-test": "자동 병합 보류: 이 HEAD를 최신 `vercel`에 합친 merge-test가 실패했습니다. `vercel`을 병합해 고친 뒤 다시 판정합니다.",
  "merge-failed": "자동 병합 실패: GitHub가 병합을 거부했습니다(실행 기록 참고). 다음 실행에서 다시 판정합니다.",
  ops: "운영 판단 대기: CI는 통과했고 소유자 결정 대상은 아닙니다. 통합 운영 모델의 결정(`MJU-FIND-DECISION`)·독립 검증·보안 검토 기록이 필요하거나, 검증 이견·보류가 남아 있습니다(docs/operations/DECISION-AUTHORITY.md, `node scripts/ci/decision.mjs brief --pr <번호>`, 기록 게시는 `mju-run record`).",
};

/** Pure. The execution record posted on a PR the executor merged under delegation (DECISION-AUTHORITY.md 6장). */
export function mergedRecord(it, sha) {
  const d = it.guard?.delegated;
  const s = (x) => (x?.session ? `${x.session}${x.url ? ` (${x.url})` : ""}` : "-");
  return [
    `MJU-FIND-MERGED sha=${it.head} merge=${sha} risk=${it.readiness?.risk ?? "-"} delegated=${d ? "yes" : "no"}`,
    "",
    d ? `운영 위임 병합: 위임 사유 ${d.reasons.join(", ")}` : "자동 병합",
    d ? `- 결정: ${s(d.decision)} model=${d.decision?.model ?? "-"} 근거: ${String(d.decision?.basis ?? "").slice(0, 300)}` : null,
    d ? `- 독립 검증: ${s(d.verify)}` : null,
    d ? `- 보안 검토: ${s(d.security)}` : null,
    d ? `- 구현 세션: ${d.implementers.join(", ") || "-"}` : null,
    `- merge-guard: ${it.guard?.description ?? "-"}`,
  ].filter((x) => x !== null).join("\n");
}

/**
 * Pure. Decide this run's actions. `items` are in merge-queue order. Each item:
 *   { number, head, base, sameRepo, author, readiness, guard, guardStatus, notices: Set, ciRun: {id, attempt, conclusion}|null,
 *     ciCompletedAt }
 * ctx: { tip, now, behind: {[n]: number|null}, mergeTests: {[n]: {status, conclusion}|null}, containedBases: Set<string> }
 * `running` names the queue head whose merge-test is still running (the applying job waits for it, awaitMergeTest).
 * @returns {{ actions: any[], wait: string|null, running: {number: number, head: string}|null }}
 */
export function planActions(items, ctx) {
  const actions = [];
  for (const it of items) {
    if (!it.sameRepo || !AUTO_AUTHORS.has(it.author ?? "")) continue;
    if (it.base !== BASE && !["production", "main"].includes(it.base) && ctx.containedBases?.has(it.base)) actions.push({ kind: "retarget", number: it.number, from: it.base });
    const codes = new Set([...(it.readiness?.blockers ?? []), ...(it.readiness?.waiting ?? [])].map((x) => x.code));
    if (codes.has("conflict") && !it.notices.has(`conflict:${it.head}`)) actions.push({ kind: "notice", number: it.number, key: `conflict:${it.head}`, text: TEXT.conflict });
    const verifyWait = ["verification-missing", "verification-stale", "verification-weaker"].some((c) => codes.has(c));
    const ciDone = !codes.has("ci-running") && !codes.has("ci-missing") && !it.readiness?.blockers?.length;
    if (verifyWait && ciDone && it.ciCompletedAt && (ctx.now - Date.parse(it.ciCompletedAt)) / 60000 >= VERIFY_NUDGE_MIN && !it.notices.has(`verify:${it.head}`)) {
      actions.push({ kind: "notice", number: it.number, key: `verify:${it.head}`, text: TEXT.verify });
    }
    // operations decision outstanding (delegation): one notice per head, as soon as CI is done, so the subscribed
    // threads and the operations model see it without anyone polling
    if ((it.guard?.ops?.length ?? 0) > 0 && !it.guard.owner?.length && ciDone && !it.notices.has(`ops:${it.head}`)) {
      actions.push({ kind: "notice", number: it.number, key: `ops:${it.head}`, text: `${TEXT.ops}\n\n현재: ${it.guard.ops.join(", ")}` });
    }
    if (codes.has("ci-failed") && it.ciRun && it.ciRun.attempt === 1 && RERUN_CONCLUSIONS.has(it.ciRun.conclusion)) actions.push({ kind: "rerun", number: it.number, runId: it.ciRun.id });
  }
  let wait = null, running = null;
  // a combination already tested on this tip goes first, then one being tested, so a queue reorder between runs (a
  // guard briefly pending while GitHub recomputes mergeability) cannot start a second merge-test or merge another PR
  // that would make the running one stale; otherwise merge-queue order
  const rank = (it) => {
    const mt = ctx.mergeTests?.[it.number];
    if (mt?.status === "completed" && mt.conclusion === "success") return 0;
    return mt && mt.status !== "completed" ? 1 : 2;
  };
  const ordered = items.map((it, i) => ({ it, i })).sort((a, b) => rank(a.it) - rank(b.it) || a.i - b.i).map((x) => x.it);
  for (const it of ordered) {
    const ok = it.sameRepo && AUTO_AUTHORS.has(it.author ?? "") && it.base === BASE && it.guard?.state === "success" && it.guard.owner.length === 0 && it.guardStatus === "success";
    if (!ok) continue;
    const behind = ctx.behind?.[it.number];
    if (behind === 0) { actions.push({ kind: "merge", number: it.number, head: it.head, why: "up-to-date" }); break; }
    if (behind === null || behind === undefined) { wait = `#${it.number}: vercel과의 차이를 읽지 못함`; break; }
    const mt = ctx.mergeTests?.[it.number] ?? null;
    if (!mt) { actions.push({ kind: "merge-test", number: it.number, head: it.head, tip: ctx.tip }); wait = `#${it.number}: merge-test 시작`; break; }
    if (mt.status !== "completed") { wait = `#${it.number}: merge-test 진행 중`; running = { number: it.number, head: it.head }; break; }
    if (mt.conclusion === "success") { actions.push({ kind: "merge", number: it.number, head: it.head, why: `merge-test ${ctx.tip.slice(0, 7)}` }); break; }
    const key = `merge-test:${it.head}:${ctx.tip}`;
    if (!it.notices.has(key)) actions.push({ kind: "notice", number: it.number, key, text: TEXT["merge-test"] });
  }
  return { actions, wait, running };
}

/** Pure: the run id and attempt GitHub encodes in an Actions check run's details_url. */
/** Pure. The Actions run behind a merge-test check: vercel's ci.yml, dispatched on vercel at exactly `tip`. */
export function trustedMergeTestRun(run, repo, tip) {
  return Boolean(run) && run.event === "workflow_dispatch" && run.path === ".github/workflows/ci.yml" && run.head_branch === BASE
    && run.head_sha === tip && run.repository?.full_name === repo && run.head_repository?.full_name === repo;
}

/** Pure. The newest merge-test check run made by GitHub Actions, or null. */
export function pickMergeTest(checkRuns) {
  return (checkRuns ?? []).filter((c) => c.app?.slug === "github-actions").sort((a, b) => String(b.started_at ?? "").localeCompare(String(a.started_at ?? "")))[0] ?? null;
}

/** The newest merge-test check of PR `n` at `head` on the vercel commit `tip` (null when none). */
export async function readMergeTest(repo, ghGetAsync, tip, n, head) {
  const page = await ghGetAsync(`repos/${repo}/commits/${tip}/check-runs?check_name=${encodeURIComponent(mergeTestName(n, head))}&filter=latest`);
  return pickMergeTest(page.check_runs);
}

/**
 * Wait (bounded) for the merge-test this job just dispatched to finish. Returns its conclusion, or null on timeout or
 * when it never appeared. Read errors only shorten the wait (the schedule picks the result up later).
 */
export async function awaitMergeTest(repo, ghGetAsync, tip, n, head, { minutes = MERGE_TEST_WAIT_MIN, pollSec = MERGE_TEST_POLL_SEC, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), now = () => Date.now() } = {}) {
  const deadline = now() + minutes * 60000;
  while (now() < deadline) {
    await sleep(pollSec * 1000);
    let mt = null;
    try { mt = await readMergeTest(repo, ghGetAsync, tip, n, head); } catch { continue; }
    if (mt?.status === "completed") return mt.conclusion ?? "unknown";
  }
  return null;
}

export const runIdFromCheck = (c) => Number(/\/actions\/runs\/(\d+)/.exec(String(c?.details_url ?? ""))?.[1] ?? 0) || null;

/** Everything planActions needs, read from GitHub (GET only). */
export async function loadState(repo, gh) {
  const { ghGetAsync, loadPr, mapPool } = gh;
  const open = await ghGetAsync(`repos/${repo}/pulls?state=open&per_page=100`);
  const isolation = await readIsolation(repo, ghGetAsync);
  const tip = (await ghGetAsync(`repos/${repo}/git/ref/heads/${BASE}`)).object.sha;
  const loaded = await mapPool(open, 4, async (p) => {
    const l = await loadPr(repo, p.number);
    const approvals = await loadApprovalChanges(repo, l.pr, l.files, ghGetAsync);
    const workflows = await loadWorkflowAudit(repo, l.pr, l.files, ghGetAsync);
    const readiness = evaluate(l);
    readiness.title = p.title;
    const delegation = delegationOn(process.env.MJU_DELEGATION) ? await loadDelegationInput(repo, l, ghGetAsync) : null;
    let guard = guardDecision(readiness, { author: l.pr.user?.login, files: l.files, approvals, isolation, workflows, delegation });
    const app = appSource();
    const bot = process.env.MJU_AUTOMERGE_BOT_LOGIN;
    // owner approval (HARDENING.md): the App's record for exactly this head satisfies the owner reasons
    if (app) guard = withOwnerApproval(guard, readiness, ownerApprovedRun(l.comments, l.pr.number, l.pr.head.sha, bot));
    const status = app
      ? { statuses: await ghGetAsync(`repos/${repo}/commits/${l.pr.head.sha}/statuses?per_page=100`).catch(() => null) }
      : await ghGetAsync(`repos/${repo}/commits/${l.pr.head.sha}/status`).catch(() => null);
    const appStatus = app ? appGuardStatus(status?.statuses, bot) : null;
    const verify = (l.checkRuns ?? []).filter((c) => c.name === "verify").sort((a, b) => String(b.started_at ?? "").localeCompare(String(a.started_at ?? "")))[0];
    let ciRun = null;
    if (verify?.status === "completed" && RERUN_CONCLUSIONS.has(verify.conclusion) && runIdFromCheck(verify)) {
      const run = await ghGetAsync(`repos/${repo}/actions/runs/${runIdFromCheck(verify)}`).catch(() => null);
      if (run) ciRun = { id: run.id, attempt: run.run_attempt, conclusion: verify.conclusion };
    }
    return {
      number: l.pr.number, head: l.pr.head.sha, base: l.pr.base?.ref, title: p.title,
      sameRepo: l.pr.head?.repo?.full_name === repo, author: l.pr.user?.login ?? null,
      readiness, guard, files: (l.files ?? []).map((f) => f.filename),
      guardStatus: app ? appStatus?.state ?? null : (status?.statuses ?? []).find((s) => s.context === GUARD_CONTEXT)?.state ?? null,
      appStatus, ownerOnly: app && awaitsOwnerOnly(guard, readiness),
      // release PR (base production): the owner approves it in the environment; the App merges it after the approval
      release: app && l.pr.base?.ref === "production" && !l.pr.draft && verify?.status === "completed" && verify?.conclusion === "success",
      notices: postedNotices(l.comments), ciRun, ciCompletedAt: verify?.completed_at ?? null,
    };
  });
  // merge-queue order: ready PRs first (light docs first, then by readiness time), then the rest by number
  const plan = planQueue(loaded.map((x) => ({ ...x.readiness, title: x.title })), Object.fromEntries(loaded.map((x) => [x.number, x.files])));
  const order = [...plan.queue.map((q) => q.number), ...loaded.map((x) => x.number).filter((n) => !plan.queue.some((q) => q.number === n)).sort((a, b) => a - b)];
  const items = order.map((n) => loaded.find((x) => x.number === n));
  const behind = {}, mergeTests = {}, containedBases = new Set();
  for (const it of items) {
    if (it.base !== BASE && it.sameRepo) {
      try {
        const ref = await ghGetAsync(`repos/${repo}/git/ref/heads/${it.base.split("/").map(encodeURIComponent).join("/")}`);
        const cmp = await ghGetAsync(`repos/${repo}/compare/${tip}...${ref.object.sha}`);
        if (["behind", "identical"].includes(cmp.status)) containedBases.add(it.base);
      } catch { /* unreadable: no retarget */ }
    }
    if (it.guard?.state !== "success" || it.base !== BASE) continue;
    try { behind[it.number] = (await ghGetAsync(`repos/${repo}/compare/${tip}...${it.head}`)).behind_by; } catch { behind[it.number] = null; }
    try {
      const mt = await readMergeTest(repo, ghGetAsync, tip, it.number, it.head);
      mergeTests[it.number] = mt ? { status: mt.status, conclusion: mt.conclusion } : null;
      // a success counts only when it came from vercel's own ci.yml, dispatched on this tip (PR #81 verification: a
      // pull_request run whose PR head is the tip could otherwise post a check of that name there); else test again
      if (mt?.conclusion === "success") {
        const id = runIdFromCheck(mt);
        const run = id ? await ghGetAsync(`repos/${repo}/actions/runs/${id}`).catch(() => null) : null;
        if (!trustedMergeTestRun(run, repo, tip)) mergeTests[it.number] = null;
      }
    } catch { mergeTests[it.number] = { status: "unknown", conclusion: null }; }
  }
  return { items, ctx: { tip, now: Date.now(), behind, mergeTests, containedBases }, isolation };
}

/**
 * The vercel rules GitHub enforces right now must still require both checks, or the executor refuses to merge. With the
 * App as status source, `merge-guard` must be required from the App's integration id (else anyone's status would do).
 */
export async function rulesInForce(repo, ghGetAsync, env = process.env) {
  try {
    const rules = await ghGetAsync(`repos/${repo}/rules/branches/${BASE}`);
    if (appSource(env)) return rulesProblems(rules, env.MJU_AUTOMERGE_APP_ID).length === 0;
    const checks = (Array.isArray(rules) ? rules : []).filter((r) => r.type === "required_status_checks").flatMap((r) => r.parameters?.required_status_checks ?? []).map((c) => c.context);
    const pr = (Array.isArray(rules) ? rules : []).some((r) => r.type === "pull_request");
    return pr && checks.includes("verify") && checks.includes(GUARD_CONTEXT);
  } catch { return false; }
}

/** Integrity freeze (integrity-watch.mjs): read the alert issues and their records. Unreadable = frozen (fail closed). */
export async function readFreeze(repo, ghGetAsync, bot) {
  try {
    const issues = await ghGetAsync(`repos/${repo}/issues?labels=mju-integrity&state=all&per_page=20`);
    const withComments = [];
    for (const is of issues ?? []) withComments.push({ ...is, comments: await ghGetAsync(`repos/${repo}/issues/${is.number}/comments?per_page=100`) });
    return { ...frozenState(withComments, bot), issues: withComments };
  } catch (e) { return { frozen: true, freeze: { key: `unreadable:${String(e?.message ?? e).slice(0, 60)}` } }; }
}

/**
 * A freeze of lookup findings only (hardening.recheckableFreeze) is read again: each no-pr commit must now resolve to a
 * PR whose merge commit it is, merged by the App (the same rule integrity-watch applies), and each rules-unreadable
 * branch must now return rules with no problem. True only if every finding is disproved; any error or doubt is false
 * (the freeze stays for the owner's clear).
 */
export async function freezeDisproved(repo, ghGetAsync, rf, { botLogin, appId, resolve }) {
  if (!rf?.findings?.length || !botLogin || !appId) return false;
  try {
    for (const f of rf.findings) {
      const m = RECHECKABLE_FINDING.exec(f);
      if (!m) return false;
      const [, branch, short] = m;
      if (short) {
        const c = await ghGetAsync(`repos/${repo}/commits/${short}`);
        const sha = String(c?.sha ?? "");
        if (!/^[0-9a-f]{40}$/.test(sha) || !sha.startsWith(short)) return false;
        const pr = await resolve(repo, ghGetAsync, sha, c.commit?.message);
        if (integrityFindings(branch, [{ sha, date: "", parents: (c.parents ?? []).length, pr }], { botLogin, since: null }).length) return false;
      } else {
        const rules = await ghGetAsync(`repos/${repo}/rules/branches/${branch}`);
        if (rulesProblems(rules, appId).length) return false;
      }
    }
    return true;
  } catch { return false; }
}

const explain = (a) => a.kind === "merge" ? `#${a.number} 병합 (head ${a.head.slice(0, 7)}, ${a.why})`
  : a.kind === "merge-test" ? `#${a.number} merge-test 시작 (head ${a.head.slice(0, 7)} + vercel ${a.tip.slice(0, 7)})`
  : a.kind === "retarget" ? `#${a.number} 대상 브랜치 ${a.from} → ${BASE}`
  : a.kind === "rerun" ? `#${a.number} CI 재실행 (run ${a.runId}, 취소·시간 초과된 첫 시도)`
  : `#${a.number} 알림 ${a.key.split(":")[0]}`;

if (process.argv[1] && import.meta.filename === process.argv[1]) {
  const gh = await import("./github-read.mjs");
  const args = process.argv.slice(2);
  const repo = gh.repoFromArgs(args);
  const lines = [];
  const wantApply = args.includes("--apply");
  let apply = wantApply && process.env.MJU_AUTOMERGE === "on" && Boolean(process.env.MJU_MERGE_TOKEN);
  if (wantApply && !apply) lines.push("dry run: MJU_AUTOMERGE가 on이 아니거나 자동 병합 App 토큰이 없음");
  if (apply && !(await rulesInForce(repo, gh.ghGetAsync))) { apply = false; lines.push("중지: vercel 규칙이 PR + verify + merge-guard(App)를 더 이상 요구하지 않음(설정 변경 확인 필요)"); }
  let disproved = null;
  if (apply && appSource()) {
    const fz = await readFreeze(repo, gh.ghGetAsync, process.env.MJU_AUTOMERGE_BOT_LOGIN);
    // A false alarm (lookup findings that a fresh read disproves) does not stop this run. Nothing is written: the freeze
    // records stay, every run re-reads them, and a merge re-reads them first (freezeUnchanged), so a real alert posted
    // at any time stops merging. A lookup freeze that is not disproved asks the owner (once per freeze); anything else
    // waits for the owner's clear (owner-approval.yml kind=clear), which integrity-watch already requested.
    if (fz.frozen && fz.issues) {
      const rf = recheckableFreeze(fz.issues, process.env.MJU_AUTOMERGE_BOT_LOGIN, WATCH_BOT);
      if (rf && await freezeDisproved(repo, gh.ghGetAsync, rf, { botLogin: process.env.MJU_AUTOMERGE_BOT_LOGIN, appId: process.env.MJU_AUTOMERGE_APP_ID, resolve: resolvePr })) {
        lines.push(`무결성 경보 #${rf.issue}: 재조회로 오탐 확인(${rf.findings.join(", ")}), 동결 없이 계속(새 경보가 오면 즉시 중지)`);
        disproved = fz.freeze;
        fz.frozen = false;
      } else if (rf && apply) {
        const runs = (await gh.ghGetAsync(`repos/${repo}/actions/workflows/owner-approval.yml/runs?per_page=100`).catch(() => null))?.workflow_runs;
        if (runs && !clearRequestedSince(runs, rf.issue, fz.freeze?.at)) {
          try { (await import("./github-write.mjs")).dispatchClear(repo, rf.issue); lines.push(`무결성 경보 #${rf.issue}: 재조회로 확인되지 않아 소유자 해제 승인 요청`); }
          catch (e) { lines.push(`해제 승인 요청 실패: ${String(e?.message ?? e).split("\n")[0].slice(0, 120)}`); }
        }
      }
    }
    if (fz.frozen) { apply = false; lines.push(`중지: 무결성 경보로 동결됨(${fz.freeze?.key ?? "-"}, 이슈 #${fz.freeze?.issue ?? "-"}). 해제는 소유자 승인(owner-approval.yml kind=clear)`); }
  }
  const write = apply ? await import("./github-write.mjs") : null;
  const approvalRuns = apply && appSource() ? ((await gh.ghGetAsync(`repos/${repo}/actions/workflows/owner-approval.yml/runs?per_page=100`).catch(() => null))?.workflow_runs ?? null) : null;
  // the App installation token lives 60 minutes: the whole run (waits included) stays inside RUN_BUDGET_MIN
  let merges = 0, waits = 0;
  const runEnds = Date.now() + RUN_BUDGET_MIN * 60000;
  // a round either merges or waits for one merge-test; a merge-test and its merge are two rounds
  for (let round = 0; round <= 2 * MAX_MERGES + 1; round += 1) {
    const { items, ctx } = await loadState(repo, gh);
    // App-sourced merge-guard (HARDENING.md): post the executor's own decision where the App's status differs, then plan
    // with it; request the owner's approval once per head for PRs that only the owner may merge
    if (apply && appSource()) {
      for (const it of items) {
        if (!it.sameRepo || !["vercel", "production"].includes(it.base)) continue;
        const want = it.base === "production" ? { state: "pending", description: `소유자 승인 필요: 릴리스 (head ${it.head.slice(0, 7)})` } : it.guard;
        // a release the owner approved (owner-approval.mjs posts success right before its merge) is never reset to pending
        const releaseApproved = it.base === "production" && it.appStatus?.state === "success" && /^소유자 승인 릴리스 /.test(String(it.appStatus?.description ?? ""));
        if (!releaseApproved && appStatusChanged(it.appStatus, want)) {
          try { write.postAppGuardStatus(repo, it.head, { state: want.state, description: want.description, targetUrl: process.env.RUN_URL || null }); it.guardStatus = want.state; }
          catch (e) { lines.push(`#${it.number} App 상태 게시 실패: ${String(e?.message ?? e).split("\n")[0].slice(0, 120)}`); }
        }
        const kind = it.ownerOnly ? "merge" : it.release ? "release" : null;
        if (kind && approvalRuns && !approvalRequested(approvalRuns, kind, it.number, it.head)) {
          try { write.dispatchOwnerApproval(repo, it.number, it.head, kind); approvalRuns.push({ display_title: `소유자 승인 ${kind} #${it.number}@${it.head.slice(0, 7)}` }); lines.push(`#${it.number} 소유자 승인 요청(${kind})`); }
          catch (e) { lines.push(`#${it.number} 소유자 승인 요청 실패: ${String(e?.message ?? e).split("\n")[0].slice(0, 120)}`); }
        }
        // the owner approved but apply failed: no PR event comes from that, so say it on the PR (once per run)
        const failed = kind ? failedApprovalCandidate(approvalRuns, kind, it.number, it.head) : null;
        const key = failed ? `approval-failed:${it.head}:${failed.id}` : null;
        if (failed && !it.notices.has(key)) {
          try {
            const jobs = (await gh.ghGetAsync(`repos/${repo}/actions/runs/${failed.id}/jobs`)).jobs;
            if (applyFailed(jobs)) {
              write.postNotice(repo, it.number, key, `⚠️ 소유자 승인 뒤 처리(apply)가 실패했습니다: https://github.com/${repo}/actions/runs/${failed.id}\n이 HEAD의 승인은 자동으로 다시 요청되지 않습니다. 로그를 확인해 원인을 고친 뒤 진행하세요.`);
              it.notices.add(key);
              lines.push(`#${it.number} 승인 apply 실패 알림 게시(run ${failed.id})`);
            }
          } catch (e) { lines.push(`#${it.number} 승인 실패 알림 못 함: ${String(e?.message ?? e).split("\n")[0].slice(0, 120)}`); }
        }
      }
    }
    const { actions, wait, running } = planActions(items, ctx);
    if (round === 0) for (const it of items) {
      // a PR with owner reasons that gets no approval request says why (#157: the log showed only the owner reasons)
      const gap = it.base === BASE && !it.ownerOnly ? ownerOnlyGap(it.guard, it.readiness) : [];
      lines.push(`#${it.number} guard=${it.guard.state}${it.guard.owner.length ? `(소유자: ${it.guard.owner.join(",")})` : ""} status=${it.guardStatus ?? "없음"}${gap.length ? ` 소유자 승인 요청 안 함: ${gap.join(",")}` : ""}`);
    }
    let merged = false;
    let awaiting = apply ? running : null;
    // after a merge only the queue moves on (the housekeeping of round 0 is not repeated)
    for (const a of round === 0 ? actions : actions.filter((x) => x.kind === "merge" || x.kind === "merge-test" || (x.kind === "notice" && x.key.startsWith("merge-test:")))) {
      if (a.kind === "merge" && merges >= MAX_MERGES) { lines.push(`보류: 이번 실행 병합 상한 ${MAX_MERGES}건`); continue; }
      if (!apply) { lines.push(`(dry run) ${explain(a)}`); continue; }
      try {
        if (a.kind === "retarget") write.retargetBase(repo, a.number);
        else if (a.kind === "notice") write.postNotice(repo, a.number, a.key, a.text);
        else if (a.kind === "rerun") write.rerunFailedJobs(repo, a.runId);
        else if (a.kind === "merge-test") { write.dispatchMergeTest(repo, a.number, a.head); awaiting = { number: a.number, head: a.head }; }
        else if (a.kind === "merge") {
          const now = await gh.ghGetAsync(`repos/${repo}/pulls/${a.number}`);
          if (now.state !== "open" || now.head?.sha !== a.head || now.base?.ref !== BASE || now.draft) { lines.push(`#${a.number} 건너뜀: 판정 뒤 PR이 바뀜`); continue; }
          // the tested combination is head + ctx.tip: if vercel moved meanwhile (an owner merge, GitHub auto-merge),
          // skip; the next round re-reads the tip and tests again
          // an integrity alert posted while this run worked stops it (with a false alarm disproved above, only that
          // exact freeze record may stand)
          if (appSource() && !freezeUnchanged(await readFreeze(repo, gh.ghGetAsync, process.env.MJU_AUTOMERGE_BOT_LOGIN), disproved)) { lines.push(`중지: 실행 중 새 무결성 경보(#${a.number} 병합 안 함)`); awaiting = null; merged = false; break; }
          const tipNow = (await gh.ghGetAsync(`repos/${repo}/git/ref/heads/${BASE}`)).object?.sha;
          if (tipNow !== ctx.tip) { lines.push(`#${a.number} 건너뜀: 판정 뒤 vercel이 바뀜(${String(ctx.tip).slice(0, 7)} → ${String(tipNow).slice(0, 7)})`); merged = true; continue; }
          const sha = write.mergePr(repo, a.number, a.head, `Merge pull request #${a.number} from ${now.head.ref}`);
          merges += 1; merged = true;
          lines.push(`${explain(a)} → ${String(sha).slice(0, 7)}`);
          // execution record for delegated merges (the decision, the reviews and the result in one place)
          const it = items.find((x) => x.number === a.number);
          if (it?.guard?.delegated) {
            try { write.postNotice(repo, a.number, `merged:${a.head}`, mergedRecord(it, sha)); lines.push(`#${a.number} 위임 병합 기록 게시`); }
            catch (e) { lines.push(`#${a.number} 위임 병합 기록 실패: ${String(e?.message ?? e).slice(0, 120)}`); }
          }
          continue;
        }
        lines.push(explain(a));
      } catch (e) {
        lines.push(`실패: ${explain(a)}: ${String(e?.stderr ?? e?.message ?? e).split("\n")[0].slice(0, 200)}`);
        if (a.kind === "merge") { try { write.postNotice(repo, a.number, `merge-failed:${a.head}`, TEXT["merge-failed"]); } catch { /* logged above */ } }
      }
    }
    if (wait) lines.push(`대기: ${wait}`);
    const left = (runEnds - Date.now()) / 60000;
    if (!merged && awaiting && merges < MAX_MERGES && waits < MAX_MERGES && left > 5) {
      waits += 1;
      const result = await awaitMergeTest(repo, gh.ghGetAsync, ctx.tip, awaiting.number, awaiting.head, { minutes: Math.min(MERGE_TEST_WAIT_MIN, left - 2) });
      lines.push(result ? `#${awaiting.number} merge-test 결과: ${result}` : `#${awaiting.number} merge-test가 ${MERGE_TEST_WAIT_MIN}분 안에 끝나지 않음(다음 실행에서 이어서 판정)`);
      if (result) continue;
    }
    if (!merged) break;
  }
  console.log(lines.join("\n"));
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, ["### auto-merge executor", "", ...lines.map((l) => `- ${l}`), ""].join("\n"));
}
