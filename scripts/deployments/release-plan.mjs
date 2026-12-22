#!/usr/bin/env node
/**
 * What a Production release would do, before anyone is asked to approve it (docs/operations/PRODUCTION-OPS.md 2장).
 * Job `plan` of deploy-production.yml: no secrets, read-only GitHub token, git history of this checkout.
 *
 *   node scripts/deployments/release-plan.mjs wait-ci     wait (max 40 min) for ci.yml's push run of this commit
 *   node scripts/deployments/release-plan.mjs plan        write the summary the approver reads and the job outputs
 *   node scripts/deployments/release-plan.mjs still-live <dpl_…>   after the approval: the plan's live version is still live
 *
 * Refuses (exit 1) when: the approval environments are not protected, the release was not what Preview ran, an existing
 * migration changed, a migration is not additive / rollback-safe, or the live version cannot be read.
 */
import { execFileSync } from "node:child_process";
import { appendFileSync, readFileSync } from "node:fs";
import path from "node:path";

import { ghGetAsync, repoFromArgs } from "../ci/github-read.mjs";
import { gateProblems, lastPreviewSha, migrationSafety, previewProblems, releaseMigrations } from "./releasePolicy.mjs";
import { waitForLive } from "./vercelApi.mjs";

const LIVE = "https://mju-find.vercel.app/api/version";
const git = (...args) => execFileSync("git", args, { encoding: "utf8", maxBuffer: 64 << 20 }).trim();
const gitOk = (...args) => { try { execFileSync("git", args, { stdio: "ignore" }); return true; } catch { return false; } };

async function waitCi(repo, sha) {
  const until = Date.now() + 40 * 60_000;
  for (;;) {
    const runs = (await ghGetAsync(`repos/${repo}/actions/workflows/ci.yml/runs?head_sha=${sha}&event=push&per_page=5`)).workflow_runs ?? [];
    if (runs.some((r) => r.status === "completed" && r.conclusion === "success")) return console.log("CI passed for this commit");
    if (runs.length && runs.every((r) => r.status === "completed")) throw new Error("이 커밋의 CI가 실패했습니다");
    if (Date.now() > until) throw new Error("이 커밋의 CI 성공을 40분 안에 확인하지 못했습니다");
    await new Promise((r) => setTimeout(r, 60_000));
  }
}

async function environment(repo, name) {
  try {
    const env = await ghGetAsync(`repos/${repo}/environments/${name}`);
    const branches = env.deployment_branch_policy?.custom_branch_policies ? (await ghGetAsync(`repos/${repo}/environments/${name}/deployment-branch-policies`)).branch_policies : [];
    return { env, branches };
  } catch { return { env: null, branches: [] }; }
}

async function plan(repo) {
  const head = git("rev-parse", "HEAD");
  const problems = [], notes = [];
  const owner = repo.split("/")[0];
  for (const [name, needsReview] of [["production-backup", false], ["production-db", true], ["production", true]]) {
    const { env, branches } = await environment(repo, name);
    problems.push(...gateProblems(name, env, branches, { reviewer: owner, needsReview }));
  }

  const live = await fetch(`${LIVE}?t=${Date.now()}`, { cache: "no-store", signal: AbortSignal.timeout(20_000) }).then((r) => r.json()).catch(() => null);
  if (!/^dpl_[A-Za-z0-9]+$/.test(live?.deploymentId ?? "") || !/^[0-9a-f]{40}$/.test(live?.gitSha ?? "")) throw new Error("현재 운영 버전을 읽지 못했습니다");
  if (!gitOk("cat-file", "-e", `${live.gitSha}^{commit}`)) throw new Error("현재 운영 커밋이 저장소 이력에 없습니다");
  const alreadyLive = live.gitSha === head;

  const parents = git("rev-list", "--parents", "-n", "1", head).split(" ").slice(1);
  const source = parents.length === 2 ? parents[1] : "";
  const previewSha = await lastPreviewSha(repo, ghGetAsync);
  const known = previewSha && gitOk("cat-file", "-e", `${previewSha}^{commit}`);
  if (!alreadyLive) {
    problems.push(...previewProblems({
      source,
      sourceInVercel: Boolean(source) && gitOk("merge-base", "--is-ancestor", source, "origin/vercel"),
      treeEqual: Boolean(source) && gitOk("diff", "--quiet", source, head),
      previewSha: known ? previewSha : null,
      previewIsAncestor: Boolean(source && known) && gitOk("merge-base", "--is-ancestor", previewSha, source),
      filesSincePreview: source && known ? git("diff", "--no-renames", "--name-only", previewSha, source).split("\n").filter(Boolean) : null,
    }));
  }

  // compared with the LIVE commit: a second run after the migration step plans the same list, and release-migrate.mjs
  // then finds nothing pending
  const m = releaseMigrations(git("diff", "--no-renames", "--name-status", live.gitSha, head, "--", "prisma/migrations"));
  problems.push(...m.problems);
  for (const name of m.added) {
    const s = migrationSafety(name, readFileSync(path.join("prisma/migrations", name, "migration.sql"), "utf8"));
    problems.push(...s.problems);
    notes.push(...s.notes);
  }

  const lines = [
    `### 릴리스 계획 ${head.slice(0, 7)}`,
    alreadyLive ? "- 이미 운영에 반영된 커밋입니다. 배포하지 않습니다." : `- 운영 반영: ${live.gitSha.slice(0, 7)} → ${head.slice(0, 7)} (릴리스 커밋 ${source.slice(0, 7) || "?"})`,
    `- 롤백 대상: \`${live.deploymentId}\` (${live.gitSha.slice(0, 7)})`,
    `- DB 마이그레이션: ${m.added.length ? m.added.map((n) => `\`${n}\``).join(", ") : "없음"}`,
    `- Preview 확인 커밋: ${previewSha?.slice(0, 7) ?? "없음"}`,
    ...notes.map((n) => `- 참고: ${n}`),
    ...problems.map((p) => `- **중단:** ${p}`),
    problems.length ? "" : m.added.length ? "- 승인 순서: ① production-db(마이그레이션) ② production(배포)" : alreadyLive ? "" : "- 승인: production(배포) 1회",
  ].filter(Boolean);
  console.log(lines.join("\n"));
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${lines.join("\n")}\n`);
  if (problems.length) throw new Error("릴리스를 시작할 수 없습니다(위 중단 사유)");
  const out = { deploy: String(!alreadyLive), migrations: m.added.join(" "), rollback: live.deploymentId, rollback_sha: live.gitSha, reference: `RELEASE-${head.slice(0, 7)}-run${process.env.GITHUB_RUN_ID ?? "0"}` };
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, Object.entries(out).map(([k, v]) => `${k}=${v}\n`).join(""));
}

const mode = process.argv[2];
try {
  const repo = repoFromArgs(process.argv);
  if (mode === "wait-ci") await waitCi(repo, git("rev-parse", "HEAD"));
  else if (mode === "plan") await plan(repo);
  else if (mode === "still-live") {
    if (!/^dpl_[A-Za-z0-9]+$/.test(process.argv[3] ?? "")) throw new Error("dpl_ id required");
    if (!(await waitForLive(process.argv[3], { tries: 3 })).ok) throw new Error("승인을 기다리는 동안 운영 버전이 바뀌었습니다(롤백 등). Deploy Production을 새로 실행하세요");
    console.log("the live version is still the planned one");
  } else { console.error("usage: release-plan.mjs wait-ci|plan|still-live <dpl_…>"); process.exitCode = 2; }
} catch (error) {
  console.error(`::error::${String(error?.message ?? error).split("\n")[0]}`);
  process.exitCode = 1;
}
