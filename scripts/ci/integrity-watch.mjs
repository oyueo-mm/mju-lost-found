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
import { frozenState, integrityFindings, RECHECKABLE_FINDING, releaseApprovalSha, rulesProblems } from "./hardening.mjs";

export const BRANCHES = ["vercel", "production"];
export const MAX_WALK = 500;

/**
 * Where each branch stood when the hardening switched on (MJU_GUARD_SOURCE_SINCE 2026-12-18T14:31:34Z): the watch checks
 * every first-parent commit above these, whatever dates the commits carry (2026-12-21: a direct push with a backdated
 * committer date used to end the date-bounded walk before it, so it was never checked). vercel: merge of #133
 * (merged 14:29:12Z); production: its tip, untouched since 2026-11-22. Moving an anchor is an owner merge (scripts/ci).
 */
export const ANCHORS = { vercel: "ec32418fa098bb7584755c60d11382b1ce57c1f0", production: "109545e41e7f5397629c5f86d226516f2ae29731" };

export const WATCH_BOT = "github-actions[bot]";

/**
 * Pure. Findings this watch already alerted (its own records only: a finding line written by anyone else, e.g. a session
 * holding the owner's identity, must not pre-empt an alert).
 */
export function seenFindings(issues) {
  const own = (issues ?? []).flatMap((is) => [{ body: is.body, user: is.user }, ...(is.comments ?? [])]).filter((c) => c?.user?.login === WATCH_BOT);
  return new Set(own.flatMap((c) => [...String(c.body ?? "").matchAll(/^- finding: (\S+)$/gm)].map((m) => m[1])));
}

const PR_LOOKUP_TRIES = 3;
const MERGE_MESSAGE = /^(?:Merge pull request|Release: merge pull request) #(\d{1,7})\b/;

/**
 * Thrown only when every commits/{sha}/pulls read failed (an error GitHub gave, not an empty answer): nothing in a
 * commit (its message, a PR number) can cause it, so it is the one case loadBranch may hold for a while.
 */
export class LookupError extends Error {}

/** A commit whose PR lookup keeps failing is held at most this long after its commit time, then it is a `no-pr`. */
export const HOLD_MAX_MS = 6 * 3600_000;

/**
 * The PR whose merge commit is `sha`, or null when GitHub says there is none. 2026-12-21: commits/{sha}/pulls once
 * answered without the PR (or failed) for a merge commit it had linked 53 minutes earlier, and the old code turned
 * that into a `no-pr` finding that froze the executor (issue #147). Now: a few tries, then the PR number in the merge
 * message, checked against that PR's own merge_commit_sha (so a message alone proves nothing). The fallback is only a
 * second chance: its failure (404 for a made-up or issue number, or any error) means "not that PR", never a hold.
 * Only when every primary read failed is it a LookupError.
 */
export async function resolvePr(repo, ghGetAsync, sha, message, { tries = PR_LOOKUP_TRIES, sleep = (ms) => new Promise((r) => setTimeout(r, ms)) } = {}) {
  const asPr = (full) => ({ number: full.number, merge_commit_sha: full.merge_commit_sha, merged_by: full.merged_by?.login ?? null, head_sha: full.head?.sha ?? null });
  let answered = false;
  for (let t = 0; t < tries; t++) {
    if (t) await sleep(2000 * t);
    let prs;
    try { prs = await ghGetAsync(`repos/${repo}/commits/${sha}/pulls`); } catch { continue; }
    answered = true;
    const p = (prs ?? []).find((x) => x.merge_commit_sha === sha && x.merged_at) ?? null;
    if (p) {
      try { return asPr(await ghGetAsync(`repos/${repo}/pulls/${p.number}`)); } catch { /* the next try, or the fallback */ }
    }
  }
  const m = MERGE_MESSAGE.exec(String(message ?? ""));
  if (m) {
    try {
      const full = await ghGetAsync(`repos/${repo}/pulls/${m[1]}`);
      if (full?.merged_at && full.merge_commit_sha === sha) return asPr(full);
    } catch { /* not that PR */ }
  }
  if (!answered) throw new LookupError(`PR 조회 실패 ${sha.slice(0, 12)}`);
  return null;
}

/**
 * What approvedRelease compares for an owner's production merge: the App's release record on the PR, the merge commit's
 * parents and tree, and the approved head's tree. Null when there is no record or any read fails (fail closed: the
 * merge then stays a finding, as before).
 */
export async function loadRelease(repo, ghGetAsync, commit, pr, botLogin) {
  try {
    const comments = await ghGetAsync(`repos/${repo}/issues/${pr.number}/comments?per_page=100`);
    const approvedSha = releaseApprovalSha(comments, pr.number, botLogin);
    if (!approvedSha) return null;
    const approved = await ghGetAsync(`repos/${repo}/commits/${approvedSha}`);
    return { approvalPr: pr.number, approvedSha, approvedTree: approved?.commit?.tree?.sha ?? null, parentShas: (commit.parents ?? []).map((p) => p.sha), tree: commit.commit?.tree?.sha ?? null };
  } catch { return null; }
}

/**
 * First-parent commits of a branch tip back to `since` (bounded), with the PR each one merged. A commit whose lookup
 * failed outright (LookupError) is held (left out of `commits`, listed in `held`) while it is younger than HOLD_MAX_MS;
 * after that it is kept with pr=null, which is a `no-pr` finding.
 * @param {string} repo @param {(path: string) => Promise<any>} ghGetAsync @param {string} branch @param {string} since
 * On production a merge not made by the App also carries `release` (loadRelease) for hardening.approvedRelease.
 * @param {{ now?: number, anchor?: string | null, botLogin?: string | null, tries?: number, sleep?: (ms: number) => Promise<void> }} [options]
 */
export async function loadBranch(repo, ghGetAsync, branch, since, options = {}) {
  const { now = Date.now(), anchor = null, botLogin = null, ...opts } = options;
  const out = [], held = [];
  let sha;
  try { sha = (await ghGetAsync(`repos/${repo}/git/ref/heads/${branch}`)).object.sha; } catch { return { commits: out, held, missing: true }; }
  for (let k = 0; k < MAX_WALK && sha; k++) {
    // with an anchor the walk ends only there: a commit's dates are whatever its author wrote, so they never end it
    if (anchor && sha === anchor) return { commits: out, held, missing: false, anchored: true };
    const c = await ghGetAsync(`repos/${repo}/commits/${sha}`);
    const date = c.commit?.committer?.date ?? "";
    if (!anchor && since && date < since) break;
    let pr = null;
    try { pr = await resolvePr(repo, ghGetAsync, sha, c.commit?.message, opts); }
    catch (e) {
      if (!(e instanceof LookupError)) throw e;
      const age = now - Date.parse(date);
      if (Number.isFinite(age) && age >= 0 && age < HOLD_MAX_MS) { held.push(sha); sha = c.parents?.[0]?.sha; continue; }
    }
    const release = branch === "production" && pr && pr.merged_by !== botLogin ? await loadRelease(repo, ghGetAsync, c, pr, botLogin) : null;
    out.push({ sha, date, parents: (c.parents ?? []).length, pr, ...(release ? { release } : {}) });
    sha = c.parents?.[0]?.sha;
  }
  // an anchor that the first-parent walk never reached: history was rewritten, or the walk hit MAX_WALK
  return { commits: out, held, missing: false, anchored: anchor ? false : undefined };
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
    let unreadable = false;
    for (const b of BRANCHES) {
      const { commits, held, missing, anchored } = await loadBranch(repo, gh.ghGetAsync, b, since, { anchor: ANCHORS[b] ?? null, botLogin: bot });
      if (missing) { lines.push(`${b}: 브랜치 없음`); continue; }
      // anchored: every commit above the anchor counts, whatever its date says
      findings.push(...integrityFindings(b, commits, { botLogin: bot, since: ANCHORS[b] ? null : since }));
      if (anchored === false) findings.push(`${b}:anchor-not-reached`);
      if (held.length) { unreadable = true; lines.push(`${b}: PR 조회 실패로 판정 보류 ${held.map((s) => s.slice(0, 12)).join(", ")} (다음 실행에서 다시 확인, ${HOLD_MAX_MS / 3600_000}시간 넘으면 no-pr)`); }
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
      // lookup-only findings go to the executor first (it lifts them itself when a fresh read disproves them, and asks
      // the owner when it cannot); anything else asks the owner at once
      if (fresh.every((f) => RECHECKABLE_FINDING.test(f))) lines.push("조회형 발견만: 실행기가 재조회로 확인하고, 확인되지 않으면 소유자 승인을 요청");
      else if (issueNo) { try { write.dispatchClear(repo, issueNo); lines.push("동결 해제 승인 요청"); } catch (e) { lines.push(`해제 요청 실패: ${String(e?.message ?? e).slice(0, 120)}`); } }
    } else if (fresh.length) lines.push(...fresh.map((f) => `(dry run) finding ${f}`));
    if (unreadable) process.exitCode = 1;
  }
  console.log(lines.join("\n"));
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, ["### integrity watch", "", ...lines.map((l) => `- ${l}`), ""].join("\n"));
}
