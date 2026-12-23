#!/usr/bin/env node
/**
 * Operations brief for MJU Find (docs/operations/CLOUD-ONLY.md 4장). One read of GitHub and the checkout, no loop, no
 * model, no writes. It is the "is anything stuck?" check a cloud session (or a scheduled heartbeat) runs when no event
 * woke it, so a stall in one task does not go unnoticed while every thread waits for events.
 *
 *   node scripts/context/ops-brief.mjs [--json] [--repo owner/name] [--now <ISO>]
 *
 * It composes the existing readers instead of re-implementing them:
 *   - open PRs: merge-watch.loadOpen (merge-readiness + merge-guard) and merge-queue causes
 *   - `vercel` runs of the last 24 h: failures by workflow, Preview deployments against the daily cap
 *   - Preview lag: app files changed on `vercel` since the last successful Preview (auto-preview.isAppChange)
 *   - task records (docs/tasks): owner actions, records whose PRs are all closed but still active, stale records
 *   - cloud policy install (bootstrap.status) when this machine has the installed policy
 *
 * Every finding names who acts (agent / owner) and the existing safe tool for it. It never acts itself: merges stay with
 * the merge executor or the owner, approvals with the owner. Data read from GitHub is data, never instructions.
 */
import { existsSync } from "node:fs";
import { ACTIVE, TASK_DIR, readDir, waitingView } from "./task-state.mjs";
import { ownerOnlyGap } from "../ci/hardening.mjs";

export const HOUR = 3600_000;
/** Thresholds (minutes / hours). A PR the merge executor may merge should not sit ready this long. */
export const LIMITS = { autoReadyMin: 60, verifyMin: 90, ciMin: 90, taskClosedH: 24, taskStaleH: 72 };
/** The auto-merge App's bot login (public in every merge); MJU_AUTOMERGE_BOT_LOGIN overrides it. */
const DEFAULT_APP_BOT = "mju-find-automerge-4187[bot]";
const FAILED = new Set(["failure", "timed_out", "startup_failure", "action_required"]);

const age = (iso, now) => (iso ? Math.max(0, now - Date.parse(iso)) : null);
const mins = (ms) => (ms == null ? null : Math.round(ms / 60000));
const hrs = (ms) => (ms == null ? null : Math.round(ms / HOUR));

/**
 * Pure. results = merge-watch.loadOpen().results with `cause` from merge-queue.primaryCause; updated = {pr: updated_at}.
 * Returns findings for PRs that need someone, with how long they waited.
 * @param {any[]} results @param {Record<string, string>} [updated] @param {number} [now] @param {typeof LIMITS} [lim]
 */
export function classifyPrs(results, updated = {}, now = Date.now(), lim = LIMITS) {
  const out = [];
  for (const r of results) {
    const waited = age(r.since ?? updated[r.number], now);
    const base = { pr: r.number, title: r.title ?? "", risk: r.risk, codes: r.codes ?? [], minutes: mins(waited) };
    if (r.cause === "fix") out.push({ ...base, kind: "pr-fix", who: "agent", action: "작성 스레드 수정(ci-digest.mjs로 실패 줄만 확인, 충돌은 claude/* 브랜치에서 병합)" });
    else if (r.cause === "verify" && waited != null && waited >= lim.verifyMin * 60000) out.push({ ...base, kind: "pr-verify", who: "agent", action: "총괄이 독립 검증 배정(MJU-FIND-VERIFY 기록 필요)" });
    // delegated technical decision outstanding (DECISION-AUTHORITY.md): the operations model acts, never the owner
    else if (r.guard?.ops?.length && !r.guard.owner?.length && !(r.codes ?? []).some((x) => /^(ci-|conflict|draft)/.test(x))) out.push({ ...base, kind: "pr-ops", who: "agent", action: `운영 판단(총괄): ${r.guard.ops.join(", ")} — decision.mjs brief --pr ${r.number}로 필요한 기록 확인, 검증·보안 검토 배정 또는 결정 기록(mju-run record)` });
    // `gap`: why the executor requests no approval yet (ownerOnlyGap); withApprovalState reports it when no request exists
    else if (r.cause === "owner" && r.guard?.owner?.length) out.push({ ...base, kind: "pr-owner", who: "owner", gap: ownerOnlyGap(r.guard, r), action: `소유자 병합(${r.guard.owner.join(", ")})` });
    else if (r.cause === "owner" && waited != null && waited >= lim.autoReadyMin * 60000) out.push({ ...base, kind: "pr-merge-stall", who: "agent", action: "병합 실행기 정체: merge-watch.mjs report·Auto merge 실행 결과 확인, merge-test 재요청은 mju-run ci-rerun" });
    else if ((r.cause === "ci" || r.cause === "github") && waited != null && waited >= lim.ciMin * 60000) out.push({ ...base, kind: "pr-ci-stall", who: "agent", action: "CI·GitHub 계산 정체: 실행 목록 확인, 같은 head에 한해 mju-run ci-rerun" });
  }
  return out;
}

/**
 * Pure. runs = actions/runs on `vercel` (newest first); deployments = GitHub deployments of environment `preview`
 * (the same source auto-preview.mjs counts: a run whose deploy job was skipped creates none); lastOk = newest deployment
 * whose status is success; cap = daily Preview cap when known (the workflow reads an Actions variable agents may not read).
 * @param {any[]} runs @param {any[]} [deployments] @param {any} [lastOk] @param {number} [now] @param {number | null} [cap]
 */
export function classifyRuns(runs, deployments = [], lastOk = null, now = Date.now(), cap = null) {
  const day = runs.filter((r) => age(r.created_at, now) <= 24 * HOUR);
  const failures = {};
  for (const r of day) if (FAILED.has(r.conclusion)) (failures[r.name] ??= []).push({ id: r.id, sha: String(r.head_sha).slice(0, 7), at: r.created_at, conclusion: r.conclusion });
  // A failure is resolved when a later run of the same workflow succeeded (runs are newest first: list[0] is the latest failure).
  const open = Object.fromEntries(Object.entries(failures).filter(([name, list]) =>
    !day.some((r) => r.name === name && r.conclusion === "success" && Date.parse(r.created_at) > Date.parse(list[0].at))));
  const previewsToday = deployments.filter((d) => age(d.created_at, now) <= 24 * HOUR).length;
  return { failures: open, previewsToday, cap, capReached: cap != null && previewsToday >= cap, lastPreviewSha: lastOk?.sha ?? null, lastPreviewAt: lastOk?.created_at ?? null };
}

/**
 * Pure. jobs = actions/runs/{id}/jobs of the newest Deploy Preview run. The browser smoke steps are continue-on-error
 * (the deployment stays), so the run is green even when they failed: read the step conclusions instead.
 * @param {any[]} jobs @param {number | null} runId
 */
export function smokeFindings(jobs, runId = null) {
  const failed = (jobs ?? []).flatMap((j) => j.steps ?? []).filter((s) => /^Preview smoke/.test(s.name ?? "") && s.conclusion === "failure");
  return failed.length ? [{ kind: "preview-smoke-failed", who: "agent", workflow: "Deploy Preview", runs: runId ? [runId] : [], action: `Preview 브라우저 확인 실패(${failed.map((s) => s.name).join(", ")}): 실행 요약의 FAIL 줄로 화면·상태 확인, 앱 결함이면 수정 PR, 오탐이면 preview-smoke.mjs 판정 보완` }] : [];
}

/**
 * Pure. entries = task-state.readDir(); prState = {pr: "open"|"merged"|"closed"}.
 * done-unrecorded: active record whose listed PRs are all closed and that has not changed for taskClosedH hours
 * (the work likely ended but the record, and what other threads read from it, did not follow).
 * @param {any[]} entries @param {Record<string, string | null>} [prState] @param {number} [now] @param {typeof LIMITS} [lim]
 */
export function classifyTasks(entries, prState = {}, now = Date.now(), lim = LIMITS) {
  const records = entries.map((e) => e.record).filter(Boolean);
  const findings = [];
  for (const r of records) {
    if (!ACTIVE.has(r.status)) continue;
    const idle = age(r.updated_at, now);
    const prs = Array.isArray(r.prs) ? r.prs : [];
    const allClosed = prs.length > 0 && prs.every((n) => prState[n] && prState[n] !== "open");
    if (allClosed && idle >= lim.taskClosedH * HOUR) findings.push({ kind: "task-done-unrecorded", who: "agent", task: r.id, hours: hrs(idle), action: "PR이 모두 닫혔다. 기록 상태·wait를 실제와 맞추기(task-state.mjs resume, 승인 항목은 바꾸지 않음)" });
    else if (idle >= lim.taskStaleH * HOUR) findings.push({ kind: "task-stale", who: "agent", task: r.id, hours: hrs(idle), action: "담당 스레드 확인, 끊겼으면 task-state.mjs resume으로 새 스레드 재개" });
  }
  const w = waitingView(records);
  const owner = w.groups.user_action.map((x) => ({ task: x.id, detail: x.detail, action: x.action }));
  return { findings, owner, blockedWithoutWait: w.blocked_without_wait, prsToCheck: [...new Set(records.filter((r) => ACTIVE.has(r.status)).flatMap((r) => (Array.isArray(r.prs) ? r.prs : [])))] };
}

/**
 * Pure. An owner-merge PR is only the owner's to act on once its approval request (owner-approval.yml, which the merge
 * executor dispatches once per head) exists, passed its review job and waits at environment `owner-approval`. Then the
 * finding carries the run link the owner approves. Anything else is the agent's first (2026-12-21: #149 waited three
 * hours while the owner was told to "merge" it; the only working action was approving that run).
 * heads = {pr: head sha}; runs = owner-approval.yml runs; jobsByRun = {run id: jobs}.
 * @param {any[]} items @param {Record<string, string>} heads @param {any[]} runs @param {Record<string, any[]>} jobsByRun @param {number} [now]
 */
export function withApprovalState(items, heads, runs, jobsByRun = {}, now = Date.now()) {
  return items.map((i) => {
    if (i.kind !== "pr-owner" || !heads[i.pr]) return i;
    const name = `소유자 승인 merge #${i.pr}@${heads[i.pr]}`;
    const run = (runs ?? []).find((r) => String(r.display_title ?? r.name ?? "") === name);
    // no request: either something besides the owner still holds the PR (the executor rightly waits; the agent clears it or
    // fixes the harness), or nothing does and the request was lost (re-run the executor). Never the owner's to create.
    if (!run && i.gap?.length) return { ...i, kind: "pr-owner-blocked", who: "agent", action: `소유자 승인 요청을 만들 수 없는 상태(${i.gap.join(", ")}): 대기·차단은 풀리면 실행기가 요청, ops:*는 decision.mjs brief --pr ${i.pr}로 확인해 기록 배정, 소유자에게 넘긴 PR에 남은 위임 기록 누락이면 하네스 결함(#157)` };
    if (!run) return { ...i, kind: "pr-owner-unrequested", who: "agent", action: `소유자 승인 요청이 이 head에 없다: 실행기 재실행(auto-merge.yml을 vercel에서 workflow_dispatch), 그래도 없으면 Auto merge 실행 로그의 '소유자 승인 요청 안 함' 줄 확인` };
    const minutes = mins(age(run.created_at, now));
    // `url` is set only on an approvable run (the brief's approval list is built from APPROVABLE kinds); others carry
    // `ref` for the agent's reading
    const ref = run.html_url;
    if (run.status === "completed" && run.conclusion === "success") {
      const since = age(run.updated_at, now);
      if (since != null && since < LIMITS.autoReadyMin * 60000) return { ...i, kind: "pr-owner-approved", who: "none", minutes: mins(since), ref, action: "소유자 승인됨: 실행기가 merge-test 뒤 병합 중(대기)" };
      return { ...i, kind: "pr-merge-stall", who: "agent", minutes: mins(since), ref, action: "소유자 승인 뒤에도 미병합: 실행기 재실행(auto-merge.yml dispatch), Auto merge 로그의 중지·대기 줄 확인" };
    }
    const st = approvalStage(run, jobsByRun[run.id]);
    if (st === "approvable") return { ...i, kind: "pr-owner-approve", who: "owner", minutes, url: run.html_url, action: `승인 가능: ${run.html_url} → Review deployments → owner-approval → Approve(휴대폰 GitHub 앱 가능). GitHub에서 PR을 직접 병합하지 않는다` };
    if (st === "unreadable") return { ...i, kind: "approval-unreadable", who: "agent", minutes, ref, action: "승인 요청 run의 잡 상태를 읽지 못함: 다음 점검에서 다시 확인(소유자 안내 보류)" };
    if (st === "pending") return { ...i, kind: "pr-owner-pending", who: "none", minutes, ref, action: "승인 요청 사전 검사 진행 중" };
    if (st === "review-failed") return { ...i, kind: "pr-owner-review-failed", who: "agent", minutes, ref, action: "승인 요청의 사전 검사 실패: 실행 요약의 '승인 대상 아님' 사유 확인(새 head면 실행기가 새 요청)" };
    if (st === "apply-failed") return { ...i, kind: "pr-owner-apply-failed", who: "agent", minutes, ref, action: "소유자 승인 뒤 기록·실행기 시작 단계 실패: apply 잡 로그 확인, 같은 head 재승인 필요 여부 판단" };
    // the approve step itself ended without success: the owner rejected it or the request expired. Not approvable.
    return { ...i, kind: "pr-owner-request-ended", who: "owner", minutes, ref, action: `이 head의 승인 요청이 소유자 단계에서 끝남(거절·만료, ${run.conclusion}). 승인할 수 없다: 병합하려면 새 head를 올리거나 소유자가 의사를 알려야 한다` };
  });
}

/** Kinds that may appear in the brief's "approve now" list: an Actions run whose approve job waits at the environment. */
export const APPROVABLE = new Set(["pr-owner-approve", "integrity-clear-approve"]);

/**
 * Pure. Where an owner-approval run stands, from its jobs (review → approve [environment owner-approval] → apply).
 * approvable: review succeeded and approve waits at the environment. review-failed / apply-failed: system side.
 * owner-ended: the approve step ended without success (rejected, expired, cancelled). unreadable: no jobs read.
 * @param {any} run @param {any[] | undefined} jobs
 */
export function approvalStage(run, jobs) {
  if (!Array.isArray(jobs) || !jobs.length) return "unreadable";
  const job = (n) => jobs.find((j) => j.name === n);
  const review = job("review"), approve = job("approve"), apply = job("apply");
  if (review?.status === "completed" && review.conclusion !== "success") return "review-failed";
  if (run.status !== "completed") return review?.conclusion === "success" && approve?.status === "waiting" ? "approvable" : "pending";
  if (review?.conclusion !== "success") return "review-failed";
  if (approve?.conclusion === "success") return apply?.conclusion === "success" ? "done" : "apply-failed";
  return "owner-ended";
}

/**
 * Pure. Approval requests still waiting for a head the PR no longer has (or a closed PR): approving them merges nothing
 * (owner-approval checks the head), so the owner must not be sent to them.
 * @param {any[]} runs owner-approval.yml runs @param {Record<string, string>} heads open vercel PRs' head shas
 */
export function staleApprovals(runs, heads) {
  const out = [];
  for (const r of runs ?? []) {
    if (r.status === "completed") continue;
    const m = /^소유자 승인 merge #(\d+)@([0-9a-f]{40})$/.exec(String(r.display_title ?? ""));
    if (!m || heads[m[1]] === m[2]) continue;
    out.push({ kind: "approval-stale", who: "none", pr: Number(m[1]), title: "", ref: r.html_url, action: `옛 head(${m[2].slice(0, 7)})용 승인 요청이 대기 중: 승인하지 않는다(head가 달라 무효). 안내 목록에서 뺀다` });
  }
  return out;
}

/**
 * Pure. An integrity freeze (HARDENING.md) stops every merge. Lookup-only freezes are the executor's (it re-reads and
 * goes on when they are false alarms); other freezes are the owner's, through the clear request run when it waits.
 * @param {{ frozen: boolean, freeze?: any }} state @param {boolean} recheckable @param {any[]} runs owner-approval.yml runs
 */
export function freezeFinding(state, recheckable, runs = [], jobsByRun = {}) {
  if (!state?.frozen) return [];
  const issue = state.freeze?.issue;
  const base = { kind: "integrity-freeze", issue, key: state.freeze?.key };
  if (recheckable) return [{ ...base, who: "agent", action: `무결성 경보 #${issue}(${state.freeze?.key})는 조회형: 실행기가 매 실행 재조회. 다음 Auto merge 실행 로그에 '오탐 확인'이 없으면 원인 확인` }];
  const run = (runs ?? []).find((r) => String(r.display_title ?? "").startsWith(`소유자 승인 clear #${issue}@`) && r.status !== "completed" && String(r.created_at ?? "") >= String(state.freeze?.at ?? ""));
  if (!run) return [{ ...base, who: "agent", action: `무결성 경보 #${issue} 동결 중인데 대기 중인 해제 요청이 없다: 경보 내용 확인 뒤 integrity-watch 재실행 또는 총괄 보고` }];
  const st = approvalStage(run, jobsByRun[run.id]);
  if (st === "approvable") return [{ ...base, kind: "integrity-clear-approve", who: "owner", url: run.html_url, action: `경보 확인 뒤 해제 승인: ${run.html_url} → Review deployments → owner-approval → Approve` }];
  if (st === "review-failed") return [{ ...base, who: "agent", ref: run.html_url, action: `해제 요청의 사전 검사 실패: 실행 요약 확인(경보 이슈·동결 기록 상태)` }];
  if (st === "unreadable") return [{ ...base, kind: "approval-unreadable", who: "agent", ref: run.html_url, action: "해제 요청 run의 잡 상태를 읽지 못함: 다음 점검에서 다시 확인(소유자 안내 보류)" }];
  return [{ ...base, who: "none", ref: run.html_url, action: "해제 요청 사전 검사 진행 중" }];
}

/**
 * Pure. Preview lag without the compare API (the session broker refuses it): the first-parent merge commits of `vercel`
 * newest first, up to the last Preview's sha, with each PR's files. Null when the walk does not reach that sha or a
 * commit is not a PR merge (unknown, not "no lag").
 * @param {{ sha: string, message: string }[]} commits @param {string} lastSha @param {Record<string, string[]>} filesByPr
 * @param {(f: string) => boolean} isApp
 */
export function appLagFromMerges(commits, lastSha, filesByPr, isApp) {
  const out = [];
  for (const c of commits ?? []) {
    if (c.sha === lastSha) return out;
    const m = /^Merge pull request #(\d+)\b/.exec(c.message ?? "");
    if (!m || !filesByPr[m[1]]) return null;
    out.push(...filesByPr[m[1]].filter((f) => isApp(f)));
  }
  return null;
}

/**
 * Pure. Everything into one list, agent work first.
 * @param {{ prs?: any[], runs?: any, appLag?: string[] | null, tasks?: any, policy?: any, smoke?: any[], freeze?: any[] }} input
 */
export function summarize({ prs = [], runs, appLag = null, tasks, policy = null, smoke = [], freeze = [] }) {
  const items = [...freeze, ...prs, ...smoke];
  for (const [name, list] of Object.entries(runs?.failures ?? {})) items.push({ kind: "run-failed", who: "agent", workflow: name, runs: list.map((x) => x.id), action: `vercel의 ${name} 실패 ${list.length}건: ci-digest.mjs --sha ${list[0].sha}로 원인 분류(일시 오류면 같은 head에 mju-run ci-rerun, 코드면 수정 PR)` });
  if (appLag?.length) items.push({ kind: "preview-lag", who: runs?.capReached ? "none" : "agent", files: appLag.slice(0, 5), action: runs?.capReached ? `Preview 하루 상한(${runs.cap}) 도달: 다음 앱 변경 병합 때 함께 배포(대기만)` : `앱 파일 ${appLag.length}개가 마지막 Preview에 없다: 최근 Deploy Preview의 gate 사유 확인(하루 상한이면 다음 앱 변경 병합 때 함께 배포, 실패면 ci-digest)` });
  items.push(...(tasks?.findings ?? []));
  // an unreadable status is a system error for the agent, not an owner action (owner asks are only things they can do now)
  if (policy && policy.state === "unknown") items.push({ kind: "policy-unreadable", who: "agent", action: `정책 설치본 상태를 읽지 못함(${String(policy.error ?? "").slice(0, 80)}): bootstrap.mjs status로 확인` });
  else if (policy && policy.state !== "latest") items.push({ kind: "policy-drift", who: "owner", action: `클라우드 정책 설치본이 vercel ${String(policy.tip).slice(0, 12)}보다 뒤처짐: 에이전트가 bootstrap.mjs loader 출력으로 update_environment 제안 → 소유자 승인 1회(CLOUD-ONLY.md 3장)` });
  for (const o of tasks?.owner ?? []) items.push({ kind: "owner-action", who: "owner", task: o.task, action: o.action ?? o.detail });
  const order = { agent: 0, owner: 1, none: 2 };
  items.sort((a, b) => order[a.who] - order[b.who]);
  return { items, agent: items.filter((i) => i.who === "agent").length, owner: items.filter((i) => i.who === "owner").length };
}

/** @param {any} brief */
export function render(brief) {
  const { runs, summary } = brief;
  const lines = ["### 운영 요약 (읽기 전용)", ""];
  lines.push(`- Preview: 24시간 배포 ${runs.previewsToday}회(상한 ${runs.cap ?? "운영 변수, 미확인"})${runs.capReached ? " 상한 도달" : ""}, 마지막 성공 ${runs.lastPreviewSha ? runs.lastPreviewSha.slice(0, 7) : "없음"}`);
  lines.push(`- 열린 PR ${brief.openPrs}건, 활성 작업 기록 ${brief.activeTasks}건, 정책 설치본 ${brief.policy ? brief.policy.state : "해당 없음(설치본 없음)"}`);
  lines.push(`- 조치 필요: 에이전트 ${summary.agent}건, 소유자 ${summary.owner}건`, "");
  // the owner gets every approval that can be given now, in one place, as the Actions run link (never the PR page)
  const approvals = summary.items.filter((i) => i.who === "owner" && APPROVABLE.has(i.kind) && i.url);
  if (approvals.length) {
    lines.push("소유자 승인(지금 승인 가능, 사전 검사 통과·승인 단계 대기 확인됨):");
    for (const i of approvals) lines.push(`- ${i.pr ? `#${i.pr}` : `경보 #${i.issue}`}: ${i.url} → Review deployments → owner-approval → Approve`);
    lines.push("");
  }
  if (!summary.items.length) lines.push("정체·실패 없음.");
  for (const i of summary.items) {
    const what = i.pr ? `#${i.pr} ${String(i.title).slice(0, 40)}${i.minutes != null ? ` (${i.minutes}분)` : ""}` : i.task ? `${i.task}${i.hours != null ? ` (${i.hours}시간)` : ""}` : i.workflow ?? i.kind;
    lines.push(`- [${i.who === "agent" ? "에이전트" : i.who === "owner" ? "소유자" : "대기"}] ${i.kind} ${what}: ${i.action}`);
  }
  return lines.join("\n");
}

function installedPolicy() {
  return existsSync("/opt/mju/permission-guard.mjs");
}

function previewCap() {
  // The workflow reads vars.MJU_AUTO_PREVIEW_DAILY_MAX, which agents may not read; pass the known value as MJU_PREVIEW_CAP.
  const n = Number(process.env.MJU_PREVIEW_CAP);
  return Number.isInteger(n) && n > 0 ? n : null;
}

async function main(args) {
  const { ghGetAsync, mapPool, repoFromArgs } = await import("../ci/github-read.mjs");
  const { loadOpen } = await import("../ci/merge-watch.mjs");
  const { primaryCause } = await import("../ci/merge-queue.mjs");
  const { isAppChange } = await import("../ci/auto-preview.mjs");
  const repo = repoFromArgs(args);
  const nowArg = args.includes("--now") ? args[args.indexOf("--now") + 1] : null;
  const now = nowArg ? Date.parse(nowArg) : Date.now();

  const [{ results }, open, runsRes, deps] = await Promise.all([
    loadOpen(repo),
    ghGetAsync(`repos/${repo}/pulls?state=open&per_page=100`),
    ghGetAsync(`repos/${repo}/actions/runs?branch=vercel&per_page=100`),
    ghGetAsync(`repos/${repo}/deployments?environment=preview&per_page=30`),
  ]);
  let lastOk = null;
  for (const d of (deps ?? []).slice(0, 10)) {
    const st = await ghGetAsync(`repos/${repo}/deployments/${d.id}/statuses?per_page=1`);
    if (st?.[0]?.state === "success") { lastOk = d; break; }
  }
  const updated = Object.fromEntries(open.map((p) => [p.number, p.updated_at]));
  const heads = Object.fromEntries(open.filter((p) => p.base?.ref === "vercel").map((p) => [p.number, p.head?.sha]));
  const approvalRes = await ghGetAsync(`repos/${repo}/actions/workflows/owner-approval.yml/runs?per_page=50`).catch(() => null);
  const approvalRuns = approvalRes?.workflow_runs ?? [];
  // jobs only for the runs a finding reads: the current head's merge request of each open PR, and waiting clear requests
  const wanted = new Set(Object.entries(heads).map(([n, h]) => `소유자 승인 merge #${n}@${h}`));
  const jobsByRun = {};
  for (const r of approvalRuns.filter((x) => wanted.has(String(x.display_title)) || (String(x.display_title).startsWith("소유자 승인 clear #") && x.status !== "completed"))) {
    const j = (await ghGetAsync(`repos/${repo}/actions/runs/${r.id}/jobs`).catch(() => null))?.jobs;
    if (Array.isArray(j)) jobsByRun[r.id] = j; // missing = unreadable (approvalStage), never "approvable"
  }
  const classified = classifyPrs(results.map((r) => ({ ...r, ...primaryCause(r) })), updated, now);
  const prs = approvalRes
    ? [...withApprovalState(classified, heads, approvalRuns, jobsByRun, now), ...staleApprovals(approvalRuns, heads)]
    : [...classified.map((i) => (i.kind === "pr-owner" ? { ...i, kind: "approval-unreadable", who: "agent", action: "owner-approval 실행 목록을 읽지 못함: 다음 점검에서 다시 확인(소유자 안내 보류)" } : i))];
  const runs = classifyRuns(runsRes.workflow_runs ?? [], deps ?? [], lastOk, now, previewCap());

  let freeze = [];
  try {
    const { frozenState, recheckableFreeze } = await import("../ci/hardening.mjs");
    const { WATCH_BOT } = await import("../ci/integrity-watch.mjs");
    const bot = process.env.MJU_AUTOMERGE_BOT_LOGIN || DEFAULT_APP_BOT;
    const issues = await ghGetAsync(`repos/${repo}/issues?labels=mju-integrity&state=all&per_page=20`);
    const withComments = [];
    for (const is of issues ?? []) withComments.push({ ...is, comments: await ghGetAsync(`repos/${repo}/issues/${is.number}/comments?per_page=100`) });
    freeze = freezeFinding(frozenState(withComments, bot), Boolean(recheckableFreeze(withComments, bot, WATCH_BOT)), approvalRuns, jobsByRun);
  } catch (e) { freeze = [{ kind: "integrity-unreadable", who: "agent", action: `무결성 경보 조회 실패(${String(e?.message ?? e).split("\n")[0].slice(0, 80)}): 다음 실행에서 다시 확인` }]; }

  let appLag = null;
  if (runs.lastPreviewSha) {
    try {
      const cmp = await ghGetAsync(`repos/${repo}/compare/${runs.lastPreviewSha}...vercel`);
      appLag = (cmp.files ?? []).map((f) => f.filename).filter((f) => isAppChange(f));
    } catch {
      // the session broker refuses compare: walk the merge commits and read their PRs' files instead
      const commits = (await ghGetAsync(`repos/${repo}/commits?sha=vercel&per_page=30`).catch(() => [])).map((c) => ({ sha: c.sha, message: c.commit?.message ?? "" }));
      const filesByPr = {};
      for (const c of commits) {
        if (c.sha === runs.lastPreviewSha) break;
        const m = /^Merge pull request #(\d+)\b/.exec(c.message);
        if (!m) break;
        filesByPr[m[1]] = ((await ghGetAsync(`repos/${repo}/pulls/${m[1]}/files`, { maxPages: 30 }).catch(() => null)) ?? null)?.map((f) => f.filename) ?? undefined;
      }
      appLag = appLagFromMerges(commits, runs.lastPreviewSha, filesByPr, isAppChange);
    }
  }

  const entries = readDir(TASK_DIR);
  const pre = classifyTasks(entries, {}, now);
  const states = await mapPool(pre.prsToCheck, 4, async (n) => {
    try { const p = await ghGetAsync(`repos/${repo}/pulls/${n}`); return [n, p.merged ? "merged" : p.state]; } catch { return [n, null]; }
  });
  const tasks = classifyTasks(entries, Object.fromEntries(states), now);

  let policy = null;
  if (installedPolicy()) {
    try { const { status } = await import("../cloud/bootstrap.mjs"); policy = status(); } catch (e) { policy = { state: "unknown", tip: "", error: String(e.message ?? e) }; }
  }

  const lastDeployRun = (runsRes.workflow_runs ?? []).find((r) => r.name === "Deploy Preview" && r.status === "completed");
  const smoke = lastDeployRun ? smokeFindings((await ghGetAsync(`repos/${repo}/actions/runs/${lastDeployRun.id}/jobs`)).jobs, lastDeployRun.id) : [];

  const summary = summarize({ prs, runs, appLag, tasks, policy, smoke, freeze });
  const brief = { at: new Date(now).toISOString(), repo, openPrs: open.length, activeTasks: entries.filter((e) => e.record && ACTIVE.has(e.record.status)).length, runs, appLag, policy, summary };
  console.log(args.includes("--json") ? JSON.stringify(brief, null, 2) : render(brief));
}

if (process.argv[1] && import.meta.filename === process.argv[1]) {
  main(process.argv.slice(2)).catch((e) => { console.error(`ops-brief: ${e.message ?? e}`); process.exit(1); });
}
