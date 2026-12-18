#!/usr/bin/env node
// App status-posting probe (docs/operations/HARDENING.md 7장, .github/tools/setup/hardening-setup.mjs).
//
// Run only by auto-merge.yml's `probe` job (workflow_dispatch probe=true by the owner, vercel only, environment
// automerge). Its App token carries statuses write and nothing else, so this path cannot merge, retarget or comment.
// It posts one `merge-guard-probe` success status on the run's vercel commit (github-write.mjs postAppProbeStatus).
// No ruleset requires that context, so it decides nothing; the setup reads it back to prove that the App can post
// statuses here BEFORE it sets MJU_GUARD_SOURCE=app and hardens the rulesets. The executor itself keeps refusing to
// act until the hardened rules are in force (merge-executor.mjs rulesInForce): this probe does not relax that.
import { postAppProbeStatus } from "./github-write.mjs";

const repo = process.env.GITHUB_REPOSITORY;
const sha = process.env.GITHUB_SHA;
const runId = process.env.GITHUB_RUN_ID;
const url = process.env.GITHUB_SERVER_URL && runId ? `${process.env.GITHUB_SERVER_URL}/${repo}/actions/runs/${runId}` : null;
try {
  postAppProbeStatus(repo, sha, { runId, targetUrl: url });
  console.log(`App 상태 게시 시험 완료: merge-guard-probe success on ${String(sha).slice(0, 7)} (run ${runId})`);
} catch (e) {
  console.log(`App 상태 게시 시험 실패: ${String(e?.message ?? e).split("\n")[0].slice(0, 200)}`);
  process.exitCode = 1;
}
