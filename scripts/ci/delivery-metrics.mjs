#!/usr/bin/env node
/**
 * Delivery metrics from GitHub facts only (docs/operations/TOKEN-EFFICIENCY.md §5). Ported from YachtLab
 * scripts/ci/delivery-metrics.mjs, reduced to what MJU Find records. One read, no loop, no model. Anything GitHub does
 * not record is printed as 미측정, never guessed. PR counts are context, not a productivity score.
 *
 *   node scripts/ci/delivery-metrics.mjs [--limit 30] [--json]
 *
 * Per merged PR (into `vercel`): open→merge, CI (`verify` start→end on the merged head), green CI→merge (waiting that
 * needs no judgement: the owner's merge), verify record→merge, rework proxy (commits pushed after the first
 * MJU-FIND-VERIFY record), and the CI failure share of pull_request runs.
 */
import { ghGet, ghGetAsync, mapPool, repoFromArgs } from "./github-read.mjs";
import { parseVerification, TRUSTED } from "./verification.mjs";
import { REQUIRED_CHECK, BASE_BRANCH } from "./merge-readiness.mjs";

const minutes = (a, b) => (a && b ? Math.round((Date.parse(b) - Date.parse(a)) / 6000) / 10 : null);
export function quantile(values, q) {
  const v = values.filter((x) => Number.isFinite(x)).sort((a, b) => a - b);
  if (!v.length) return null;
  const i = (v.length - 1) * q, lo = Math.floor(i), hi = Math.ceil(i);
  return Math.round((v[lo] + (v[hi] - v[lo]) * (i - lo)) * 10) / 10;
}

/** Pure: one merged PR's timings. */
export function prMetrics({ pr, checkRuns, comments, commits }) {
  const ci = (checkRuns ?? []).filter((c) => c.name === REQUIRED_CHECK && c.status === "completed").sort((a, b) => String(a.started_at).localeCompare(String(b.started_at)));
  const lastGreen = ci.filter((c) => c.conclusion === "success").pop();
  const verdicts = (comments ?? []).filter((c) => TRUSTED.has(c.author_association)).map((c) => ({ at: c.created_at, v: parseVerification(c.body) })).filter((x) => x.v).sort((a, b) => String(a.at).localeCompare(String(b.at)));
  const records = verdicts.map((x) => x.at);
  const firstVerify = records[0] ?? null;
  const rework = firstVerify ? (commits ?? []).filter((c) => (c.parents?.length ?? 1) < 2 && String(c.commit?.committer?.date ?? "") > firstVerify).length : null;
  return {
    number: pr.number,
    title: String(pr.title ?? "").slice(0, 60),
    openToMerge: minutes(pr.created_at, pr.merged_at),
    ci: ci.length ? minutes(ci[0].started_at, ci[ci.length - 1].completed_at) : null,
    greenToMerge: lastGreen ? minutes(lastGreen.completed_at, pr.merged_at) : null,
    verifyToMerge: firstVerify ? minutes(records[records.length - 1], pr.merged_at) : null,
    verified: Boolean(firstVerify),
    rework,
    model: implementingModel(commits),
    firstPass: verdicts.length ? verdicts[0].v.result === "pass" && verdicts[0].v.blockers === 0 : null,
    blockers: verdicts.length ? verdicts[0].v.blockers : null, // first record only: a re-verification repeats open blockers
  };
}

/**
 * Pure. The model that wrote the PR, from its commits' Co-Authored-By trailers (merge commits skipped): one name,
 * "혼합" for several, null when no commit names one. The trailer is self-reported and carries no effort level.
 */
export function implementingModel(commits) {
  const names = new Set();
  for (const c of commits ?? []) {
    if ((c.parents?.length ?? 1) > 1) continue;
    for (const m of String(c.commit?.message ?? "").matchAll(/^Co-Authored-By:\s*(Claude [A-Za-z]+ \d+(?:\.\d+)?)\b/gim)) names.add(m[1]);
  }
  return names.size > 1 ? "혼합" : ([...names][0] ?? null);
}

/** Pure. Facts per implementing model for model choice, not a ranking: task difficulty differs between models. */
export function byModel(rows) {
  const groups = new Map();
  for (const r of rows) groups.set(r.model ?? "미기록", [...(groups.get(r.model ?? "미기록") ?? []), r]);
  return [...groups].map(([model, list]) => {
    const judged = list.filter((r) => r.firstPass !== null);
    const mean = (k) => (judged.length ? Math.round((judged.reduce((n, r) => n + (r[k] ?? 0), 0) / judged.length) * 100) / 100 : null);
    return {
      model, prs: list.length, verified: judged.length,
      firstPassShare: judged.length ? Math.round((judged.filter((r) => r.firstPass).length / judged.length) * 100) : null,
      blockersPerPr: mean("blockers"), reworkPerPr: mean("rework"), openToMergeP50: quantile(list.map((r) => r.openToMerge).filter((x) => x !== null), 0.5),
    };
  }).sort((a, b) => b.prs - a.prs);
}

export function summarize(rows, runs = []) {
  const col = (k) => rows.map((r) => r[k]).filter((x) => x !== null);
  const stat = (k) => ({ p50: quantile(col(k), 0.5), p90: quantile(col(k), 0.9), n: col(k).length });
  const prRuns = runs.filter((r) => r.event === "pull_request" && r.status === "completed");
  const bad = prRuns.filter((r) => ["failure", "cancelled", "timed_out"].includes(r.conclusion)).length;
  return {
    merged: rows.length,
    openToMerge: stat("openToMerge"), ci: stat("ci"), greenToMerge: stat("greenToMerge"), verifyToMerge: stat("verifyToMerge"),
    verifiedShare: rows.length ? Math.round((rows.filter((r) => r.verified).length / rows.length) * 100) : null,
    reworkCommits: col("rework").reduce((a, b) => a + b, 0),
    ciFailShare: prRuns.length ? Math.round((bad / prRuns.length) * 100) : null,
    notMeasured: ["모델 호출·토큰(token-usage.mjs로 세션별만)", "Preview/Production 배포 시간(배포 워크플로 실행 기록이 쌓인 뒤)", "사용자 승인 대기 중 사람의 부재 시간"],
  };
}

if (process.argv[1] && import.meta.filename === process.argv[1]) {
  const args = process.argv.slice(2);
  const repo = repoFromArgs(args);
  const limit = args.includes("--limit") ? Number(args[args.indexOf("--limit") + 1]) : 30;
  const closed = ghGet(`repos/${repo}/pulls?state=closed&base=${BASE_BRANCH}&sort=updated&direction=desc&per_page=100`);
  const merged = closed.filter((p) => p.merged_at).slice(0, limit);
  const rows = await mapPool(merged, 4, async (pr) => {
    const [checks, comments, commits] = await Promise.all([
      ghGetAsync(`repos/${repo}/commits/${pr.head.sha}/check-runs?per_page=100`),
      ghGetAsync(`repos/${repo}/issues/${pr.number}/comments`, { maxPages: 2 }),
      ghGetAsync(`repos/${repo}/pulls/${pr.number}/commits`, { maxPages: 2 }),
    ]);
    return prMetrics({ pr, checkRuns: checks.check_runs ?? [], comments, commits });
  });
  const runs = ghGet(`repos/${repo}/actions/runs?per_page=100`).workflow_runs ?? [];
  const sum = summarize(rows, runs);
  if (args.includes("--json")) console.log(JSON.stringify({ summary: sum, models: byModel(rows), prs: rows }, null, 2));
  else {
    const f = (s) => (s.n ? `p50 ${s.p50}분 / p90 ${s.p90}분 (n=${s.n})` : "미측정");
    console.log([
      `병합된 PR ${sum.merged}건 (base ${BASE_BRANCH})`,
      `열림→병합: ${f(sum.openToMerge)}`, `CI(${REQUIRED_CHECK}): ${f(sum.ci)}`, `CI 통과→병합(소유자 대기): ${f(sum.greenToMerge)}`,
      `검증 기록→병합: ${f(sum.verifyToMerge)} · 검증 기록 있는 PR ${sum.verifiedShare ?? "미측정"}%`,
      `재작업(검증 뒤 커밋, 추정): ${sum.reworkCommits} · PR CI 실패·취소 비율: ${sum.ciFailShare ?? "미측정"}%`,
      "구현 모델별(커밋 트레일러 기준, 작업 난이도 차이는 보정하지 않음):",
      ...byModel(rows).map((m) => `- ${m.model}: PR ${m.prs} · 첫 검증 통과 ${m.firstPassShare ?? "미측정"}% (n=${m.verified}) · 첫 검증 blocker/PR ${m.blockersPerPr ?? "미측정"} · PR당 재작업 커밋 ${m.reworkPerPr ?? "미측정"} · 열림→병합 p50 ${m.openToMergeP50 ?? "미측정"}분`),
      `미측정: ${sum.notMeasured.join("; ")}`,
    ].join("\n"));
  }
}
