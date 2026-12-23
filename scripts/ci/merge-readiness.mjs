#!/usr/bin/env node
/**
 * READ-ONLY merge readiness for one MJU Find PR (docs/operations/DELIVERY-POLICY.md §5). Ported from YachtLab
 * scripts/ci/merge-readiness.mjs. It never merges, approves, updates a branch or enables auto-merge: on this repository
 * the merge itself is always the owner's click (AGENTS.md; ruleset "vercel: PR + CI 필수"). The result says whether
 * everything an agent can provide is in place, so the owner is asked once, only when the PR is actually ready.
 *
 * READY for the owner's merge when all hold:
 *   - open, not a draft, no hold label, base is `vercel` (never `main`)
 *   - mergeable (no conflict); `behind` is fine (the ruleset does not require an up-to-date branch) but reported
 *   - the required check `verify` succeeded ON THE CURRENT HEAD
 *   - risk (pr-risk.mjs): low = CI only; medium/high = a trusted MJU-FIND-VERIFY record for THIS head whose risk is
 *     at least the PR's, result=pass, blockers=0
 * High-risk PRs also carry `ownerApprovalNote`: they may need a separate approval step beyond the merge
 * (migration order, Production deploy, secrets), per AGENTS.md. This script does not decide that approval.
 *
 * Usage: node scripts/ci/merge-readiness.mjs <pr> [--repo owner/name] [--json]   (exit 0 = ready)
 */
import { classifyRisk, RISKS } from "./pr-risk.mjs";
import { findVerification } from "./verification.mjs";

export const REQUIRED_CHECK = "verify";
export const BASE_BRANCH = "vercel";
export const HOLD_LABELS = new Set(["do-not-merge", "hold", "blocked", "needs-owner", "wip"]);

/**
 * Pure. Prerequisite PR numbers named in a PR body: lines `Depends-on: #12, #13` or `선행 PR: #12` (case-insensitive,
 * at the start of a line). The PR itself is ignored. At most 10.
 * @param {string | null | undefined} body @param {number | null} [self]
 */
export function dependsOn(body, self = null) {
  const out = new Set();
  for (const m of String(body ?? "").matchAll(/^[ \t>*-]*(?:depends[- ]on|선행\s*PR|선행)\s*:\s*([^\n]+)$/gim)) {
    for (const n of m[1].matchAll(/#(\d{1,6})\b/g)) if (Number(n[1]) !== self) out.add(Number(n[1]));
  }
  return [...out].slice(0, 10);
}
const rank = (r) => RISKS.indexOf(r);

/**
 * Pure. Inputs are GitHub REST objects (see github-read.loadPr).
 * @param {{pr: any, files: any[], checkRuns: any[], comments: any[], inherited?: any, commentsComplete?: boolean, dependencies?: any[]}} input
 * @returns {any}
 */
export function evaluate({ pr, files, checkRuns, comments, inherited = null, commentsComplete = true, dependencies = [] }) {
  const blockers = [], waiting = [];
  const add = (list, code, text) => list.push({ code, text });
  const head = pr.head?.sha;
  const risk = classifyRisk(files);
  if (Number.isInteger(pr.changed_files) && pr.changed_files > (files?.length ?? 0)) {
    risk.risk = "high";
    risk.reasons.push(`변경 파일 ${pr.changed_files}개 중 ${files?.length ?? 0}개만 읽음: high로 처리`);
  }
  const labels = new Set((pr.labels ?? []).map((l) => (typeof l === "string" ? l : l.name)));

  if (pr.state !== "open" || pr.merged) add(blockers, "closed", "PR이 열려 있지 않음");
  if (pr.draft) add(blockers, "draft", "Draft 상태");
  if (pr.base?.ref && pr.base.ref !== BASE_BRANCH) add(blockers, "wrong-base", `대상 브랜치가 ${pr.base.ref}(허용: ${BASE_BRANCH})`);
  for (const l of labels) if (HOLD_LABELS.has(l)) add(blockers, "hold-label", `보류 라벨: ${l}`);
  if (pr.mergeable_state === "dirty" || pr.mergeable === false) add(blockers, "conflict", `${BASE_BRANCH}와 충돌`);
  else if (pr.mergeable === null || pr.mergeable === undefined || pr.mergeable_state === "unknown") add(waiting, "mergeable-unknown", "GitHub가 병합 가능 여부를 계산 중");

  // Prerequisite PRs (`Depends-on: #N` in the PR body, dependsOn()): merge only after every one of them merged.
  for (const d of dependencies ?? []) {
    if (d.merged) continue;
    if (d.error) add(waiting, "dependency-unreadable", `선행 PR #${d.number} 상태를 읽지 못함`);
    else if (d.state === "closed") add(blockers, "dependency-closed", `선행 PR #${d.number}이 병합되지 않고 닫힘`);
    else add(waiting, "dependency-open", `선행 PR #${d.number} 병합 대기`);
  }

  const ci = (checkRuns ?? []).filter((c) => c.name === REQUIRED_CHECK).sort((a, b) => String(b.started_at ?? "").localeCompare(String(a.started_at ?? "")))[0];
  if (!ci) add(waiting, "ci-missing", `현재 HEAD에 ${REQUIRED_CHECK} 검사 없음`);
  else if (ci.status !== "completed") add(waiting, "ci-running", `${REQUIRED_CHECK} 실행 중`);
  else if (ci.conclusion !== "success") add(blockers, "ci-failed", `${REQUIRED_CHECK} ${ci.conclusion}`);

  const v = findVerification(comments, head);
  // A record for an earlier head carries over only when the caller proved the PR's own diff is unchanged
  // (github-read.inheritedRecord: the later commits only merged the base branch in).
  if (!v.current && inherited) { v.current = { ...inherited, inheritedFrom: inherited.sha }; v.stale = Math.max(0, v.stale - 1); }
  if (risk.risk !== "low") {
    if (!commentsComplete) add(waiting, "verification-unreadable", "PR 댓글을 모두 읽지 못함(검증 기록 판정 불가)");
    else if (!v.current) add(waiting, v.stale ? "verification-stale" : "verification-missing", v.stale ? "독립 검증 기록이 이전 커밋 기준(재검증 필요)" : `독립 검증 기록 없음(위험도 ${risk.risk})`);
    else if (v.current.result !== "pass") add(blockers, "verification-failed", `독립 검증 결과: ${v.current.result}`);
    else if (v.current.blockers > 0) add(blockers, "open-blockers", `미해결 차단 ${v.current.blockers}건`);
    else if (rank(v.current.risk) < rank(risk.risk)) add(waiting, "verification-weaker", `검증 위험도(${v.current.risk}) < PR 위험도(${risk.risk})`);
  }

  const state = blockers.length ? "blocked" : waiting.length ? "waiting" : "ready";
  const marks = [v.current?.at, ci?.conclusion === "success" ? ci.completed_at : null].filter(Boolean).sort();
  const since = state !== "ready" ? null : risk.risk === "low" ? (ci?.completed_at ?? null) : (marks.pop() ?? null);
  return {
    number: pr.number, head, base: pr.base?.ref ?? null, state, ready: state === "ready", since,
    risk: risk.risk, riskReasons: risk.reasons, blockers, waiting,
    behind: pr.mergeable_state === "behind",
    verification: { required: risk.risk !== "low", record: v.current, staleRecords: v.stale },
    nextAction: state === "ready" ? "owner-merge" : null,
    ownerApprovalNote: risk.risk === "high" ? "high: 병합 외에 마이그레이션·배포·시크릿 승인이 따로 필요한지 PR 본문에서 확인" : null,
  };
}

if (process.argv[1] && import.meta.filename === process.argv[1]) {
  const { loadPr, repoFromArgs } = await import("./github-read.mjs");
  const args = process.argv.slice(2);
  const n = Number(args.find((a) => /^\d+$/.test(a)));
  if (!n) { console.error("usage: merge-readiness.mjs <pr> [--repo owner/name] [--json]"); process.exit(2); }
  const r = evaluate(await loadPr(repoFromArgs(args), n));
  if (args.includes("--json")) console.log(JSON.stringify(r, null, 2));
  else {
    console.log(`#${r.number} ${r.state} risk=${r.risk} head=${r.head?.slice(0, 7)}${r.behind ? " behind" : ""}${r.ready ? " → 소유자 병합 가능" : ""}`);
    for (const b of r.blockers) console.log(`  blocked  ${b.code}: ${b.text}`);
    for (const w of r.waiting) console.log(`  waiting  ${w.code}: ${w.text}`);
    if (r.ownerApprovalNote) console.log(`  note     ${r.ownerApprovalNote}`);
  }
  process.exit(r.ready ? 0 : 1);
}
