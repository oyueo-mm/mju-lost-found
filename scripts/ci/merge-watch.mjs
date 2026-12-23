#!/usr/bin/env node
/**
 * Open-PR status and auto-merge switch for MJU Find (docs/operations/DELIVERY-POLICY.md §5, AUTO-MERGE.md). Ported
 * from YachtLab scripts/ci/merge-watch.mjs. There is no update-branch (the `vercel` ruleset is not strict) and no
 * merge command: GitHub auto-merge merges, gated by the required `merge-guard` status. One run = one read of GitHub.
 *
 *   report [--stale-min N] [--json]   every open PR: ready / waiting / blocked with codes, PRs ready > N min (default 60)
 *   plan [--json]                     who acts next on each PR and the order to offer ready PRs to the owner
 *   drain --dry-run                   prints the next step and every PR auto-merge would be switched on for
 *   drain --apply                     switch auto-merge on for every eligible PR (see enable)
 *   enable <pr> [--apply]             switch auto-merge on for one PR. Refused unless (a) the owner applied the permission
 *                                     change (repo auto-merge allowed + `merge-guard` required on vercel) and (b) the PR
 *                                     is eligible: no blocker, not owner-merge (risk high, policy file, other author),
 *                                     only CI/GitHub still pending. Without --apply it only says what it would do.
 *
 * Repository: --repo owner/name, else $GITHUB_REPOSITORY, else oyueo-mm/mju-lost-found.
 */
import { evaluate } from "./merge-readiness.mjs";
import { automationArmed, guardDecision, loadApprovalChanges, loadWorkflowAudit, readIsolation } from "./merge-guard.mjs";
import { ghGetAsync, loadPr, mapPool, repoFromArgs } from "./github-read.mjs";
import { delegationOn, loadDelegationInput } from "./delegation.mjs";
import { planQueue, renderPlan, primaryCause, CAUSES } from "./merge-queue.mjs";
import { appendFileSync } from "node:fs";

/** Every open PR evaluated, four at a time. */
export async function loadOpen(repo) {
  const open = await ghGetAsync(`repos/${repo}/pulls?state=open`, { maxPages: 2 });
  const isolation = await readIsolation(repo, ghGetAsync);
  const loaded = await mapPool(open, 4, async (p) => {
    const l = await loadPr(repo, p.number);
    return { ...l, approvals: await loadApprovalChanges(repo, l.pr, l.files, ghGetAsync), workflows: await loadWorkflowAudit(repo, l.pr, l.files, ghGetAsync),
      // read-only view of the same decision merge-guard posts (DECISION-AUTHORITY.md); `enable` below keeps the old rules
      delegation: delegationOn(process.env.MJU_DELEGATION) ? await loadDelegationInput(repo, l, ghGetAsync) : null };
  });
  const filesByPr = {};
  const results = loaded.map((l, i) => {
    const r = evaluate(l);
    r.title = open[i].title;
    r.author = open[i].user?.login ?? null;
    r.automation = /^automation\//.test(open[i].head?.ref ?? "");
    r.autoMerge = open[i].auto_merge != null;
    r.guard = guardDecision(r, { author: r.author, files: l.files, approvals: l.approvals, isolation, workflows: l.workflows, delegation: l.delegation });
    filesByPr[r.number] = (l.files ?? []).map((f) => f.filename);
    return r;
  });
  return { results, filesByPr };
}

export function longWaits(results, now = Date.now(), staleMin = 60) {
  return results.filter((r) => r.ready && r.since && (now - Date.parse(r.since)) / 60000 >= staleMin)
    .map((r) => ({ number: r.number, minutes: Math.round((now - Date.parse(r.since)) / 60000) }));
}

/** The single next step, described, never executed. */
export function nextStep(plan) {
  if (plan.queue.length) return `#${plan.queue[0].number} owner-merge (dry run: 이 도구는 병합하지 않음; 소유자에게 ${plan.queue.length}건 묶어 요청)`;
  const a = plan.attention.find((x) => x.cause === "fix" || x.cause === "verify");
  return a ? `#${a.number} ${CAUSES[a.cause]} (${a.codes.join("/")})` : "할 일 없음(CI·GitHub 대기만 있음)";
}

/** PRs auto-merge would be switched on for (eligible and not already on). Pure. */
export function enableCandidates(results) {
  return results.filter((r) => r.guard?.autoEligible && !r.autoMerge).map((r) => r.number);
}

async function enable(repo, numbers, apply) {
  const { enableAutoMerge } = await import("./github-write.mjs");
  const arm = await automationArmed(repo, ghGetAsync);
  const isolation = await readIsolation(repo, ghGetAsync);
  const out = [];
  if (!arm.armed) out.push(`자동 병합 비활성(권한 변경안 미적용): ${arm.reasons.join(", ")}`);
  for (const n of numbers) {
    const loaded = await loadPr(repo, n);
    const r = evaluate(loaded);
    // with the delegation records too, so an operations hold or an escalation is seen here as in merge-guard
    // (2026-12-17 independent verification, recommendation 7)
    const delegation = delegationOn(process.env.MJU_DELEGATION) ? await loadDelegationInput(repo, loaded, ghGetAsync) : null;
    const d = guardDecision(r, { author: loaded.pr.user?.login, files: loaded.files, approvals: await loadApprovalChanges(repo, loaded.pr, loaded.files, ghGetAsync), isolation, workflows: await loadWorkflowAudit(repo, loaded.pr, loaded.files, ghGetAsync), delegation });
    if (!d.autoEligible) { out.push(`#${n} not eligible: ${d.description}`); continue; }
    if (!apply || !arm.armed) { out.push(`#${n} eligible: would switch auto-merge on (dry run) — ${d.description}`); continue; }
    enableAutoMerge(repo, n);
    const after = await ghGetAsync(`repos/${repo}/pulls/${n}`);
    out.push(after.head?.sha === r.head ? `#${n} auto-merge on (head ${r.head.slice(0, 7)}, ${d.description})` : `#${n} auto-merge on, but head moved to ${after.head?.sha?.slice(0, 7)}: merge-guard re-checks it`);
  }
  return { lines: out, ok: arm.armed || !apply };
}

if (process.argv[1] && import.meta.filename === process.argv[1]) {
  const args = process.argv.slice(2);
  const cmd = args[0];
  const repo = repoFromArgs(args);
  const usage = "usage: merge-watch.mjs report [--stale-min N] [--json] | plan [--json] | drain --dry-run|--apply | enable <pr> [--apply] [--repo owner/name]";
  if (cmd === "drain" && args.includes("--dry-run") === args.includes("--apply")) { console.error("drain needs exactly one of --dry-run / --apply"); process.exit(2); }
  if (cmd === "enable") {
    const n = Number(args.slice(1).find((a) => /^\d+$/.test(a)));
    if (!n) { console.error(usage); process.exit(2); }
    const res = await enable(repo, [n], args.includes("--apply"));
    console.log(res.lines.join("\n"));
    process.exit(res.ok ? 0 : 1);
  }
  if (!["report", "plan", "drain"].includes(cmd)) { console.error(usage); process.exit(2); }
  const { results, filesByPr } = await loadOpen(repo);
  const plan = planQueue(results, filesByPr);
  if (cmd === "plan") console.log(args.includes("--json") ? JSON.stringify(plan, null, 2) : renderPlan(plan));
  else if (cmd === "drain") {
    const candidates = enableCandidates(results);
    console.log(nextStep(plan));
    if (!candidates.length) console.log("auto-merge 대상 없음");
    else {
      const res = await enable(repo, candidates, args.includes("--apply"));
      console.log(res.lines.join("\n"));
      if (!res.ok) process.exit(1);
    }
  }
  else {
    const staleMin = args.includes("--stale-min") ? Number(args[args.indexOf("--stale-min") + 1]) : 60;
    const stale = longWaits(results, Date.now(), staleMin);
    if (args.includes("--json")) console.log(JSON.stringify({ results, stale }, null, 2));
    else {
      const lines = ["### 열린 PR 상태 (읽기 전용)", "", "| PR | 상태 | 위험도 | 사유 | 병합 | 다음 |", "|---|---|---|---|---|---|"];
      for (const r of results) lines.push(`| #${r.number} ${String(r.title).slice(0, 48).replace(/\|/g, "/")} | ${r.state} | ${r.risk} | ${[...r.blockers, ...r.waiting].map((x) => x.code).join(", ") || "—"} | ${r.guard.owner.length ? `소유자(${r.guard.owner.join(",")})` : r.autoMerge ? "자동(켜짐)" : "자동 가능"} | ${CAUSES[primaryCause(r).cause]} |`);
      lines.push("", stale.length ? `**${staleMin}분 넘게 병합 가능한 채 대기:** ${stale.map((s) => `#${s.number}(${s.minutes}분)`).join(", ")}` : `${staleMin}분 넘게 병합 가능한 채 대기한 PR 없음`, "", renderPlan(plan));
      console.log(lines.join("\n"));
      if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, lines.join("\n") + "\n");
    }
  }
}
