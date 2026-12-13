#!/usr/bin/env node
/**
 * Should this `vercel` commit get an automatic Preview deployment? (docs/operations/AUTO-MERGE.md §3-5)
 * Called by deploy-preview.yml's secret-free `gate` job when CI succeeded on a vercel push (workflow_run) and the
 * repository variable MJU_AUTO_PREVIEW is `on`. A manual run (workflow_dispatch) never asks this script.
 *
 * Deploy only when BOTH hold:
 *   1. something the deployed app is built from changed since the last successful `preview` deployment (docs, task records,
 *      tests, CI tooling and workflows alone do not change the app: no deployment, no 0.31 GB of Function Storage);
 *   2. fewer than MAX_PER_DAY (default 3) `preview` deployments started in the last 24 hours (Hobby storage and CPU).
 * Unknown (API error, no earlier run to compare with) means deploy: the Storage guard in the deploy job still applies.
 *
 * Output: `deploy=true|false` and `reason=...` lines appended to $GITHUB_OUTPUT (and printed).
 * Usage: node scripts/ci/auto-preview.mjs --sha <40-hex> [--repo owner/name]
 */
import { appendFileSync } from "node:fs";

/** Paths that do not change the deployed application. */
export const NON_APP = [
  /^docs\//,
  /^[^/]+\.md$/,
  /^\.github\/(workflows|ISSUE_TEMPLATE)\//,
  /^\.github\/(CODEOWNERS|dependabot\.yml)$/,
  /^scripts\/(ci|context|cloud)\//,
  /\.test\.(m?[jt]sx?)$/,
  /^\.claude\//,
];

export const isAppChange = (path) => !NON_APP.some((re) => re.test(path));

/** Pure. files: compare-API file entries (or null when unknown); recentRuns: successful runs in the last 24 h. */
export function decide({ files, recentRuns, maxPerDay = 3 }) {
  if (recentRuns >= maxPerDay) return { deploy: false, reason: `daily cap: ${recentRuns} Preview deployments in 24h (max ${maxPerDay})` };
  if (files === null) return { deploy: true, reason: "no earlier Preview to compare with (or diff unreadable)" };
  const app = files.flatMap((f) => [f.filename, f.previous_filename].filter(Boolean)).filter(isAppChange);
  return app.length ? { deploy: true, reason: `app files changed: ${app.slice(0, 3).join(", ")}${app.length > 3 ? ` +${app.length - 3}` : ""}` } : { deploy: false, reason: "only docs/tests/CI tooling changed since the last Preview" };
}

if (process.argv[1] && import.meta.filename === process.argv[1]) {
  const { ghGetAsync, repoFromArgs } = await import("./github-read.mjs");
  const args = process.argv.slice(2);
  const repo = repoFromArgs(args);
  const sha = args.includes("--sha") ? args[args.indexOf("--sha") + 1] : "";
  if (!/^[0-9a-f]{40}$/.test(sha)) { console.error("usage: auto-preview.mjs --sha <40-hex>"); process.exit(2); }
  const maxPerDay = Number(process.env.MAX_PER_DAY || 3);
  let files = null, recentRuns = 0;
  try {
    // GitHub deployments of environment `preview` = runs whose deploy job actually started (a skipped run creates none).
    const deps = await ghGetAsync(`repos/${repo}/deployments?environment=preview&per_page=30`);
    const dayAgo = Date.now() - 24 * 3600 * 1000;
    recentRuns = (deps ?? []).filter((d) => Date.parse(d.created_at) >= dayAgo).length;
    let last = null;
    for (const d of (deps ?? []).slice(0, 10)) {
      const st = await ghGetAsync(`repos/${repo}/deployments/${d.id}/statuses?per_page=1`);
      if (st?.[0]?.state === "success") { last = d; break; }
    }
    if (last && last.sha !== sha) {
      const cmp = await ghGetAsync(`repos/${repo}/compare/${last.sha}...${sha}`);
      files = Array.isArray(cmp.files) && cmp.files.length < 300 && cmp.status === "ahead" ? cmp.files : null;
    } else if (last) files = [];
  } catch (e) {
    console.error(`auto-preview: GitHub read failed (${e.message.split("\n")[0]}); deploying`);
  }
  const d = decide({ files, recentRuns, maxPerDay });
  const out = `deploy=${d.deploy}\nreason=${d.reason.replace(/\n/g, " ")}\n`;
  process.stdout.write(out);
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, out);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `### Auto Preview\n- ${d.deploy ? "deploy" : "skip"}: ${d.reason}\n`);
}
