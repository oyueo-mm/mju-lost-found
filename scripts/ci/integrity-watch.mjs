/**
 * Integrity watch (docs/operations/HARDENING.md). Runs only in .github/workflows/integrity-watch.yml on vercel.
 *
 * Detects merges that skipped the checks, after the owner's hardening setup (MJU_GUARD_SOURCE=app since
 * MJU_GUARD_SOURCE_SINCE):
 *   - every first-parent commit on vercel and production since the switch must be the merge commit of a PR that the
 *     auto-merge App merged (an admin bypass, a direct push or a merge by any other identity is a finding);
 *   - the rules GitHub enforces on both branches must still require a PR, `verify` and `merge-guard` from the App.
 * A new finding opens (or reuses) the alert issue (label mju-integrity, assigned to the owner) with a freeze record:
 * the executor stops merging until the owner approves a clear request in environment `owner-approval` (requested here
 * at once, so the owner can review and approve from GitHub mobile).
 *
 *   node scripts/ci/integrity-watch.mjs [--apply]   (writes only with --apply inside Actions)
 */
import { appendFileSync } from "node:fs";
import { frozenState, integrityFindings, rulesProblems } from "./hardening.mjs";

export const BRANCHES = ["vercel", "production"];
const MAX_WALK = 200;

export const WATCH_BOT = "github-actions[bot]";

/**
 * Pure. Findings this watch already alerted (its own records only: a finding line written by anyone else, e.g. a session
 * holding the owner's identity, must not pre-empt an alert).
 */
export function seenFindings(issues) {
  const own = (issues ?? []).flatMap((is) => [{ body: is.body, user: is.user }, ...(is.comments ?? [])]).filter((c) => c?.user?.login === WATCH_BOT);
  return new Set(own.flatMap((c) => [...String(c.body ?? "").matchAll(/^- finding: (\S+)$/gm)].map((m) => m[1])));
}

/** First-parent commits of a branch tip back to `since` (bounded), with the PR each one merged. */
export async function loadBranch(repo, ghGetAsync, branch, since) {
  const out = [];
  let sha;
  try { sha = (await ghGetAsync(`repos/${repo}/git/ref/heads/${branch}`)).object.sha; } catch { return { commits: out, missing: true }; }
  for (let k = 0; k < MAX_WALK && sha; k++) {
    const c = await ghGetAsync(`repos/${repo}/commits/${sha}`);
    const date = c.commit?.committer?.date ?? "";
    if (since && date < since) break;
    let pr = null;
    try {
      const prs = await ghGetAsync(`repos/${repo}/commits/${sha}/pulls`);
      const p = (prs ?? []).find((x) => x.merge_commit_sha === sha && x.merged_at) ?? null;
      if (p) {
        const full = await ghGetAsync(`repos/${repo}/pulls/${p.number}`);
        pr = { number: p.number, merge_commit_sha: full.merge_commit_sha, merged_by: full.merged_by?.login ?? null };
      }
    } catch { pr = null; }
    out.push({ sha, date, parents: (c.parents ?? []).length, pr });
    sha = c.parents?.[0]?.sha;
  }
  return { commits: out, missing: false };
}

if (process.argv[1] && import.meta.filename === process.argv[1]) {
  const gh = await import("./github-read.mjs");
  const args = process.argv.slice(2);
  const repo = gh.repoFromArgs(args);
  const apply = args.includes("--apply") && process.env.GITHUB_ACTIONS === "true";
  const bot = process.env.MJU_AUTOMERGE_BOT_LOGIN, appId = process.env.MJU_AUTOMERGE_APP_ID, since = process.env.MJU_GUARD_SOURCE_SINCE;
  const lines = [];
  if (process.env.MJU_GUARD_SOURCE !== "app" || !bot || !appId || !since) {
    lines.push("휴면: 소유자 강화 설정(MJU_GUARD_SOURCE=app, MJU_AUTOMERGE_BOT_LOGIN, MJU_AUTOMERGE_APP_ID, MJU_GUARD_SOURCE_SINCE) 전");
  } else {
    const findings = [];
    for (const b of BRANCHES) {
      const { commits, missing } = await loadBranch(repo, gh.ghGetAsync, b, since);
      if (missing) { lines.push(`${b}: 브랜치 없음`); continue; }
      findings.push(...integrityFindings(b, commits, { botLogin: bot, since }));
      let rules = null;
      try { rules = await gh.ghGetAsync(`repos/${repo}/rules/branches/${b}`); } catch { findings.push(`${b}:rules-unreadable`); }
      if (rules) findings.push(...rulesProblems(rules, appId).map((p) => `${b}:${p}`));
      lines.push(`${b}: 커밋 ${commits.length}개 확인`);
    }
    const issues = await gh.ghGetAsync(`repos/${repo}/issues?labels=mju-integrity&state=all&per_page=20`);
    const withComments = [];
    for (const is of issues ?? []) withComments.push({ ...is, comments: await gh.ghGetAsync(`repos/${repo}/issues/${is.number}/comments?per_page=100`) });
    const seen = seenFindings(withComments);
    const fresh = findings.filter((f) => !seen.has(f));
    const fz = frozenState(withComments, bot);
    lines.push(`발견 ${findings.length}건(새 ${fresh.length}건), 동결 ${fz.frozen ? "중" : "아님"}`);
    if (fresh.length && apply) {
      const write = await import("./github-write.mjs");
      const open = (issues ?? []).find((is) => is.state === "open");
      const body = [`MJU-INTEGRITY freeze key=${fresh[0]}`, "", "검사 없는 병합 또는 규칙 변경이 감지되어 자동 병합을 멈췄습니다. 내용을 확인한 뒤 소유자 승인 요청(Owner approval, kind=clear)을 승인하면 해제됩니다.", "", ...fresh.map((f) => `- finding: ${f}`)].join("\n");
      const res = write.postIntegrityAlert(repo, open?.number ?? null, "MJU 무결성 경보: 검사 없는 병합 또는 규칙 변경", body);
      let issueNo = open?.number ?? null;
      try { issueNo = issueNo ?? JSON.parse(res).number; } catch { /* 번호 없음 */ }
      lines.push(`경보 게시(이슈 #${issueNo ?? "?"})`);
      if (issueNo) { try { write.dispatchClear(repo, issueNo); lines.push("동결 해제 승인 요청"); } catch (e) { lines.push(`해제 요청 실패: ${String(e?.message ?? e).slice(0, 120)}`); } }
    } else if (fresh.length) lines.push(...fresh.map((f) => `(dry run) finding ${f}`));
  }
  console.log(lines.join("\n"));
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, ["### integrity watch", "", ...lines.map((l) => `- ${l}`), ""].join("\n"));
}
