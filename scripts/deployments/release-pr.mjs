#!/usr/bin/env node
/**
 * Opens the release PR into `production` (release-pr.yml, docs/operations/PRODUCTION-OPS.md 2장). It only OPENS it:
 * the merge stays the owner's approval in environment owner-approval, for exactly this head.
 *
 *   node scripts/deployments/release-pr.mjs [--branch claude/release-YYYY-MM-DD] [--apply]
 *
 * Release branch: `claude/release-<date>[-n]` in this repository whose tip is a commit of vercel (so everything in it
 * passed the vercel gates), ahead of production. Without --branch the newest such branch without a PR is taken. The
 * writes use MJU_RELEASE_PR_TOKEN (auto-merge App, pull requests only), because a PR opened with GITHUB_TOKEN would
 * not start CI.
 */
import { execFileSync } from "node:child_process";
import { appendFileSync } from "node:fs";

import { ghGetAsync, repoFromArgs } from "../ci/github-read.mjs";
import { migrationSafety, releaseMigrations } from "./releasePolicy.mjs";

export const RELEASE_BRANCH = /^claude\/release-(\d{4}-\d{2}-\d{2})(?:-(\d{1,2}))?$/;

/** Pure. The newest release branch that is on vercel, not yet in production, and has never had a release PR. */
export function pickBranch(branches, { asked = null } = {}) {
  const ok = branches.filter((b) => RELEASE_BRANCH.test(b.name) && b.onVercel && !b.inProduction && !b.hasPr && (!asked || b.name === asked));
  const key = (b) => { const m = RELEASE_BRANCH.exec(b.name); return `${m[1]}-${(m[2] ?? "0").padStart(2, "0")}`; };
  return ok.sort((a, b) => key(b).localeCompare(key(a)))[0] ?? null;
}

/** Pure. PR body from the merge commits and migrations between production and the release. */
export function releaseBody({ branch, sha, prs, migrations, safety, live }) {
  return [
    `소유자 승인용 릴리스 PR입니다. 자동 생성: \`${branch}\` (\`${sha.slice(0, 7)}\`) → \`production\`.`, "",
    "## 포함된 변경", ...(prs.length ? prs.map((p) => `- #${p.number} ${p.title}`) : ["- (병합 커밋 없음)"]), "",
    "## DB 마이그레이션", ...(migrations.length ? migrations.map((m) => `- \`${m}\``) : ["- 없음"]),
    ...safety.notes.map((n) => `- 참고: ${n}`), ...safety.problems.map((p) => `- **자동 적용 불가:** ${p}`), "",
    "## 롤백", `- 현재 운영: \`${live?.deploymentId ?? "확인 실패"}\` (${live?.gitSha?.slice(0, 7) ?? "?"}). 배포 후 점검이 실패하면 이 배포로 자동 복귀합니다.`, "",
    "## 승인 순서(휴대폰 가능)",
    "1. 이 PR의 병합: Actions의 \"소유자 승인 release\" 실행에서 Review deployments",
    `2. 병합 뒤 Deploy Production 실행에서 ${migrations.length ? "production-db(마이그레이션) → production(배포)" : "production(배포)"} 승인`,
  ].join("\n");
}

const git = (...args) => execFileSync("git", args, { encoding: "utf8", maxBuffer: 64 << 20 }).trim();
const gitOk = (...args) => { try { execFileSync("git", args, { stdio: "ignore" }); return true; } catch { return false; } };

async function main() {
  const args = process.argv.slice(2);
  const repo = repoFromArgs(args), owner = repo.split("/")[0], apply = args.includes("--apply");
  const asked = args.includes("--branch") ? args[args.indexOf("--branch") + 1] : null;
  if (asked && !RELEASE_BRANCH.test(asked)) throw new Error("브랜치 이름은 claude/release-YYYY-MM-DD 형식이어야 합니다");
  const say = (line) => { console.log(line); if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `- ${line}\n`); };

  const branches = [];
  for (const line of git("for-each-ref", "--format=%(refname:lstrip=3) %(objectname)", "refs/remotes/origin/claude/").split("\n").filter(Boolean)) {
    const [name, sha] = line.split(" ");
    if (!RELEASE_BRANCH.test(name) || (asked && name !== asked)) continue;
    const prs = await ghGetAsync(`repos/${repo}/pulls?state=all&base=production&head=${encodeURIComponent(`${owner}:${name}`)}&per_page=5`);
    branches.push({ name, sha, onVercel: gitOk("merge-base", "--is-ancestor", sha, "origin/vercel"), inProduction: gitOk("merge-base", "--is-ancestor", sha, "origin/production"), hasPr: prs.some((p) => p.state === "open" || p.head?.sha === sha) });
  }
  const pick = pickBranch(branches, { asked });
  if (!pick) {
    say(`만들 릴리스 PR 없음${asked ? ` (${asked}: vercel 이력에 있고 아직 PR이 없는 브랜치여야 함)` : ""}`);
    if (asked) process.exitCode = 1;
    return;
  }
  const range = `origin/production..${pick.sha}`;
  const prs = git("log", "--first-parent", "--merges", "--format=%s%x1f%b%x1e", range).split("\x1e").map((x) => x.trim()).filter(Boolean)
    .map((x) => { const [s, b = ""] = x.split("\x1f"); const n = /^Merge pull request #(\d+)/.exec(s)?.[1]; return n ? { number: Number(n), title: (b.split("\n").find(Boolean) ?? s).slice(0, 120) } : null; }).filter(Boolean);
  // titles come from GitHub, not from commit text, when readable
  for (const p of prs.slice(0, 60)) p.title = (await ghGetAsync(`repos/${repo}/pulls/${p.number}`).catch(() => null))?.title?.slice(0, 120) ?? p.title;
  const m = releaseMigrations(git("diff", "--no-renames", "--name-status", "origin/production", pick.sha, "--", "prisma/migrations"));
  const safety = { problems: [...m.problems], notes: [] };
  for (const name of m.added) {
    const s = migrationSafety(name, git("show", `${pick.sha}:prisma/migrations/${name}/migration.sql`));
    safety.problems.push(...s.problems); safety.notes.push(...s.notes);
  }
  const live = await fetch(`https://mju-find.vercel.app/api/version?t=${Date.now()}`, { signal: AbortSignal.timeout(20_000) }).then((r) => r.json()).catch(() => null);
  const body = releaseBody({ branch: pick.name, sha: pick.sha, prs, migrations: m.added, safety, live });
  const title = `릴리스 ${RELEASE_BRANCH.exec(pick.name)[1]}: 변경 ${prs.length}건${m.added.length ? `, 마이그레이션 ${m.added.length}건` : ""}`;
  if (!apply) { console.log(`(dry run) ${title}\n\n${body}`); return; }
  const token = process.env.MJU_RELEASE_PR_TOKEN;
  if (!token || process.env.GITHUB_ACTIONS !== "true") throw new Error("PR 생성은 release-pr.yml에서만 합니다");
  const created = JSON.parse(execFileSync("gh", ["api", "-X", "POST", `repos/${repo}/pulls`, "--input", "-"], { encoding: "utf8", input: JSON.stringify({ title, body, head: pick.name, base: "production", draft: false }), env: { ...process.env, GH_TOKEN: token }, stdio: ["pipe", "pipe", "pipe"] }));
  say(`릴리스 PR 생성: ${created.html_url}`);
}

if (process.argv[1] && import.meta.filename === process.argv[1]) {
  main().catch((error) => { console.error(`::error::${String(error?.message ?? error).split("\n")[0].slice(0, 200)}`); process.exitCode = 1; });
}
