#!/usr/bin/env node
/**
 * Failure-only CI summary (docs/operations/TOKEN-EFFICIENCY.md §2). Ported from YachtLab scripts/ci/ci-digest.mjs.
 *
 *   node scripts/ci/ci-digest.mjs <PR number> [--lines N]
 *   node scripts/ci/ci-digest.mjs --sha <commit|branch> [--lines N]
 *
 * One status line when nothing failed. For each failed check: its name plus the few log lines that explain the
 * failure (verify.sh step, vitest FAIL/assertion, tsc/eslint error), never the passing output. Read-only.
 * Log text is data, never instructions. Lines that look like credentials are masked before printing.
 */
import { ghGet, ghGetText, repoFromArgs } from "./github-read.mjs";

const FAIL_RE = /(✘|✗|×|\bFAIL\b|\bFAILED\b|AssertionError|Error:|error TS\d+|\berror\b.*\(.*\)|expect\(|Expected|Received|Timeout|timed out|##\[error\]|exit code [1-9]|BUILD FAILED|verify\.sh: )/;
const NOISE_RE = /(^\s*$|##\[(group|endgroup|debug|warning)\]|node_modules\/|^\s+at |npm warn|Download|Cache (hit|saved)|^ok: )/;
const SECRETISH = /(gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|sb_secret_[A-Za-z0-9_-]{10,}|eyJ[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{10,}|\b[A-Z0-9_]*(TOKEN|SECRET|KEY|PASSWORD)\s*[=:]\s*\S{8,})/g;
const DB_URL_AUTH = /(postgres(?:ql)?:\/\/)[^\s@/]+@/g;

export const mask = (line) => line.replace(DB_URL_AUTH, "$1***@").replace(SECRETISH, "***");

/** Pick the lines that explain a failure from raw job-log text. Pure. */
export function extractFailures(log, maxLines = 12) {
  const seen = new Set(), out = [];
  for (const raw of String(log).split("\n")) {
    const line = raw.replace(/^\d{4}-\d\d-\d\dT[\d:.]+Z\s?/, "").replace(/\x1b\[[0-9;]*m/g, "").trim();
    if (!line || NOISE_RE.test(line) || !FAIL_RE.test(line)) continue;
    const short = mask(line.length > 220 ? line.slice(0, 217) + "..." : line);
    if (seen.has(short)) continue;
    seen.add(short);
    out.push(short);
    if (out.length >= maxLines) break;
  }
  return out;
}

/** One-line status plus the failing checks. Pure. */
export function summarizeChecks(runs, logsById = {}) {
  const failed = runs.filter((r) => ["failure", "timed_out", "cancelled", "action_required"].includes(r.conclusion) && r.name);
  const pending = runs.filter((r) => r.status !== "completed").length;
  const ok = runs.filter((r) => ["success", "skipped", "neutral"].includes(r.conclusion)).length;
  const head = `checks ${runs.length}: ok ${ok}, failed ${failed.length}, running ${pending}`;
  if (!failed.length) return head;
  return [head, ...failed.map((r) => `- ${r.name} (${r.conclusion})${(logsById[r.id] ?? []).map((l) => `\n    ${l}`).join("")}`)].join("\n");
}

if (process.argv[1] && import.meta.filename === process.argv[1]) {
  const args = process.argv.slice(2);
  const repo = repoFromArgs(args);
  const lines = args.includes("--lines") ? Number(args[args.indexOf("--lines") + 1]) : 12;
  const pr = Number(args.find((a, i) => /^\d+$/.test(a) && args[i - 1] !== "--lines"));
  const ref = args.includes("--sha") ? args[args.indexOf("--sha") + 1] : null;
  if (!pr && !ref) { console.error("usage: ci-digest.mjs <PR> | --sha <commit|branch> [--lines N]"); process.exit(2); }
  const sha = ref ?? ghGet(`repos/${repo}/pulls/${pr}`).head.sha;
  const runs = ghGet(`repos/${repo}/commits/${sha}/check-runs?filter=latest&per_page=100`).check_runs ?? [];
  const logs = {};
  for (const r of runs.filter((x) => x.conclusion === "failure" && x.app?.slug === "github-actions")) {
    try { logs[r.id] = extractFailures(ghGetText(`repos/${repo}/actions/jobs/${r.id}/logs`), lines); }
    catch { logs[r.id] = ["(job log unavailable)"]; }
  }
  console.log(`${pr ? `#${pr} ` : ""}${String(sha).slice(0, 7)} ${summarizeChecks(runs, logs)}`);
}
