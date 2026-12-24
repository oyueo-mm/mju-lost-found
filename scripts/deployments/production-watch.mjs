#!/usr/bin/env node
/**
 * Production watch without the owner's PC (production-watch.yml, docs/operations/PRODUCTION-OPS.md 4장).
 *
 * Every run: a light public health check, the age of the newest successful cloud backup, and whether an owner-merged
 * release is really live. Starts the daily backup when it is due (production-backup.yml on `production`; that workflow,
 * not this one, holds the credentials). Problems go to ONE issue (label mju-ops-alert, assigned to the owner, which
 * GitHub Mobile notifies about); it is commented on only when the set of problems changes and closed when all is well.
 *
 * GITHUB_TOKEN only: issues write, actions write (start the backup; keep its own schedule from the 60-day inactivity
 * switch-off). It cannot approve, deploy or read a credential. Without --apply nothing is written.
 */
import { execFileSync } from "node:child_process";

import { ghGetAsync, repoFromArgs } from "../ci/github-read.mjs";
import { check } from "./production-smoke.mjs";
import { lastStoredBackup, watchPlan } from "./releasePolicy.mjs";

const LABEL = "mju-ops-alert";
const BOT = "github-actions[bot]";
const MARK = /<!-- mju-ops-alert keys=([^>]*) -->/;

/** Pure. The issue text; the keys marker lets the next run see whether anything changed. */
export function alertBody(alerts, runUrl) {
  return [
    `<!-- mju-ops-alert keys=${alerts.map((a) => a.key).sort().join(",")} -->`,
    "자동 점검에서 확인이 필요한 항목이 있습니다.", "",
    ...alerts.map((a) => `- ${a.text}`), "",
    `점검 실행: ${runUrl}`,
    "대응 절차: docs/operations/PRODUCTION-OPS.md 4장. 문제가 사라지면 이 이슈는 자동으로 닫힙니다.",
  ].join("\n");
}

/** Pure. What to do with the alert issue. `current` = the open issue with the keys of its newest bot marker. */
export function issueAction(current, alerts) {
  const keys = alerts.map((a) => a.key).sort().join(",");
  if (!alerts.length) return current ? "close" : "none";
  if (!current) return "open";
  return current.keys === keys ? "none" : "comment";
}

async function main() {
  const args = process.argv.slice(2);
  const repo = repoFromArgs(args), apply = args.includes("--apply");
  const rest = (method, path, body) => execFileSync("gh", ["api", "-X", method, `repos/${repo}/${path}`, ...(body ? ["--input", "-"] : [])], { encoding: "utf8", input: body ? JSON.stringify(body) : undefined, stdio: ["pipe", "pipe", "pipe"] });

  const health = await check({ quick: true, waitMs: 20_000 });
  const live = health.find((h) => h.name === "version");
  const runs = (await ghGetAsync(`repos/${repo}/actions/workflows/production-backup.yml/runs?branch=production&per_page=30`)).workflow_runs ?? [];
  // a run skipped by the switch is `skipped`, not a success
  const stored = await lastStoredBackup(runs.filter((r) => r.status === "completed"), async (id) => (await ghGetAsync(`repos/${repo}/actions/runs/${Number(id)}/jobs?per_page=20`)).jobs ?? []);
  const productionSha = (await ghGetAsync(`repos/${repo}/git/ref/heads/production`)).object.sha;
  let productionMergedAt = null, liveContainsProduction = false;
  if (live?.gitSha && live.gitSha !== productionSha) {
    productionMergedAt = (await ghGetAsync(`repos/${repo}/commits/${productionSha}`)).commit?.committer?.date ?? null;
    const cmp = await ghGetAsync(`repos/${repo}/compare/${productionSha}...${live.gitSha}`).catch(() => null);
    liveContainsProduction = ["ahead", "identical"].includes(cmp?.status);
  }
  const plan = watchPlan({
    now: Date.now(), health,
    lastBackupAt: stored.at, backupUndeleted: stored.undeleted,
    lastBackupAttemptAt: runs[0]?.run_started_at ?? null,
    backupRunning: runs.some((r) => r.status !== "completed"),
    liveSha: live?.gitSha ?? null, productionSha, productionMergedAt, liveContainsProduction,
  });

  const open = (await ghGetAsync(`repos/${repo}/issues?labels=${LABEL}&state=open&per_page=10`)).find((i) => !i.pull_request && i.user?.login === BOT) ?? null;
  let current = null;
  if (open) {
    const comments = await ghGetAsync(`repos/${repo}/issues/${open.number}/comments`, { maxPages: 5 });
    const marks = [open, ...comments].filter((c) => c.user?.login === BOT).map((c) => MARK.exec(c.body ?? "")?.[1]).filter((k) => k !== undefined);
    current = { number: open.number, keys: marks.at(-1) ?? "" };
  }
  const action = issueAction(current, plan.alerts);
  console.log(JSON.stringify({ apply, startBackup: plan.startBackup, alerts: plan.alerts.map((a) => a.key), issue: action, live: live?.detail ?? null }));
  if (!apply) return;

  const runUrl = `https://github.com/${repo}/actions/runs/${process.env.GITHUB_RUN_ID ?? ""}`;
  if (plan.startBackup) rest("POST", "actions/workflows/production-backup.yml/dispatches", { ref: "production" });
  if (action === "open") rest("POST", "issues", { title: "운영 자동 점검: 확인 필요", body: alertBody(plan.alerts, runUrl), labels: [LABEL], assignees: [repo.split("/")[0]] });
  if (action === "comment") rest("POST", `issues/${current.number}/comments`, { body: alertBody(plan.alerts, runUrl) });
  if (action === "close") {
    rest("POST", `issues/${current.number}/comments`, { body: `모든 점검이 정상으로 돌아왔습니다. ${runUrl}` });
    rest("PATCH", `issues/${current.number}`, { state: "closed", state_reason: "completed" });
  }
  // GitHub switches schedules of a public repository off after 60 days without a commit; enabling again resets that
  rest("PUT", "actions/workflows/production-watch.yml/enable");
}

if (process.argv[1] && import.meta.filename === process.argv[1]) {
  main().catch((error) => { console.error(`::error::운영 점검을 마치지 못함: ${String(error?.message ?? error).split("\n")[0].slice(0, 200)}`); process.exitCode = 1; });
}
