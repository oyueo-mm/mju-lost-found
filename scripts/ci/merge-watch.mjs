#!/usr/bin/env node
/**
 * READ-ONLY open-PR status for MJU Find (docs/operations/DELIVERY-POLICY.md §5). Ported from YachtLab
 * scripts/ci/merge-watch.mjs WITHOUT its write commands (enable / update-branch / guard / drain --apply): here the
 * owner merges, and agents never merge, approve or change protection (AGENTS.md). One run = one read of GitHub.
 *
 *   report [--stale-min N] [--json]   every open PR: ready / waiting / blocked with codes, PRs ready > N min (default 60)
 *   plan [--json]                     who acts next on each PR and the order to offer ready PRs to the owner
 *   drain --dry-run                   prints the single next step (always a dry run; there is no apply mode)
 *
 * Repository: --repo owner/name, else $GITHUB_REPOSITORY, else oyueo-mm/mju-lost-found.
 */
import { evaluate } from "./merge-readiness.mjs";
import { ghGetAsync, loadPr, mapPool, repoFromArgs } from "./github-read.mjs";
import { planQueue, renderPlan, primaryCause, CAUSES } from "./merge-queue.mjs";
import { appendFileSync } from "node:fs";

/** Every open PR evaluated, four at a time. */
export async function loadOpen(repo) {
  const open = await ghGetAsync(`repos/${repo}/pulls?state=open`, { maxPages: 2 });
  const loaded = await mapPool(open, 4, (p) => loadPr(repo, p.number));
  const filesByPr = {};
  const results = loaded.map((l, i) => {
    const r = evaluate(l);
    r.title = open[i].title;
    r.author = open[i].user?.login ?? null;
    r.automation = /^automation\//.test(open[i].head?.ref ?? "");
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

if (import.meta.url === `file://${process.argv[1]}`) {
  const args = process.argv.slice(2);
  const cmd = args[0];
  const repo = repoFromArgs(args);
  if (cmd === "drain" && !args.includes("--dry-run")) { console.error("drain is dry-run only on MJU Find: pass --dry-run (agents never merge)"); process.exit(2); }
  if (!["report", "plan", "drain"].includes(cmd)) { console.error("usage: merge-watch.mjs report [--stale-min N] [--json] | plan [--json] | drain --dry-run [--repo owner/name]"); process.exit(2); }
  const { results, filesByPr } = await loadOpen(repo);
  const plan = planQueue(results, filesByPr);
  if (cmd === "plan") console.log(args.includes("--json") ? JSON.stringify(plan, null, 2) : renderPlan(plan));
  else if (cmd === "drain") console.log(nextStep(plan));
  else {
    const staleMin = args.includes("--stale-min") ? Number(args[args.indexOf("--stale-min") + 1]) : 60;
    const stale = longWaits(results, Date.now(), staleMin);
    if (args.includes("--json")) console.log(JSON.stringify({ results, stale }, null, 2));
    else {
      const lines = ["### 열린 PR 상태 (읽기 전용)", "", "| PR | 상태 | 위험도 | 사유 | 다음 |", "|---|---|---|---|---|"];
      for (const r of results) lines.push(`| #${r.number} ${String(r.title).slice(0, 48).replace(/\|/g, "/")} | ${r.state} | ${r.risk} | ${[...r.blockers, ...r.waiting].map((x) => x.code).join(", ") || "—"} | ${CAUSES[primaryCause(r).cause]} |`);
      lines.push("", stale.length ? `**${staleMin}분 넘게 병합 가능한 채 대기:** ${stale.map((s) => `#${s.number}(${s.minutes}분)`).join(", ")}` : `${staleMin}분 넘게 병합 가능한 채 대기한 PR 없음`, "", renderPlan(plan));
      console.log(lines.join("\n"));
      if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, lines.join("\n") + "\n");
    }
  }
}
