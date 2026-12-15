#!/usr/bin/env node
/**
 * Close Dependabot PRs that `vercel` no longer needs (docs/operations/AUTO-MERGE.md §3-6). A Dependabot PR for a
 * GitHub Action is superseded when every `uses: <action>@<sha> # v<version>` pin in .github/workflows of the `vercel`
 * tip is already at or above the PR's target version (for example after an integrated bump such as PR #7), or when the
 * action is no longer used at all. Anything unclear (a pin without a version comment, another ecosystem, an unreadable
 * title) is kept for a person: unknown is never "done".
 *
 * Usage: node scripts/ci/dependabot-cleanup.mjs [--apply] [--root DIR] [--repo owner/name]
 *   --root  checkout of the vercel tip to read workflows from (default: current directory). --apply refuses unless
 *           that checkout IS the current vercel tip.
 *   --apply closes the superseded PRs with a comment, only when env MJU_DEPENDABOT_CLEANUP=on (repository variable).
 * Closing is reversible (reopen). Merging Dependabot PRs is never automated: they change CI/CD (risk high).
 */
import { appendFileSync, existsSync, readdirSync, readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { join } from "node:path";

const TITLE = /\bbump (\S+) from v?(\S+) to v?(\S+)/i;

export function parseBump(title) {
  const m = TITLE.exec(String(title ?? ""));
  return m ? { dep: m[1], from: m[2], to: m[3] } : null;
}

/** Numeric dotted compare; null when either side is not a plain version. */
export function compareVersions(a, b) {
  const parse = (v) => (/^\d+(\.\d+)*$/.test(String(v ?? "")) ? String(v).split(".").map(Number) : null);
  const x = parse(a), y = parse(b);
  if (!x || !y) return null;
  for (let i = 0; i < Math.max(x.length, y.length); i += 1) {
    const d = (x[i] ?? 0) - (y[i] ?? 0);
    if (d) return Math.sign(d);
  }
  return 0;
}

/** Every pin of `dep` in the given workflow texts: { ref, version|null }. */
export function actionPins(texts, dep) {
  const esc = dep.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");
  const re = new RegExp(`uses:\\s*["']?${esc}@([^\\s"']+)["']?(?:\\s*#\\s*v?(\\d+(?:\\.\\d+)*))?`, "g");
  const pins = [];
  for (const t of texts) for (const m of t.matchAll(re)) pins.push({ ref: m[1], version: m[2] ?? (/^v?\d+(\.\d+)*$/.test(m[1]) ? m[1].replace(/^v/, "") : null) });
  return pins;
}

/** Pure decision for one open PR. */
export function judge(pr, workflowTexts) {
  if (pr.user?.login !== "dependabot[bot]") return { action: "keep", reason: "not Dependabot" };
  if (!/^dependabot\/github_actions\//.test(pr.head?.ref ?? "")) return { action: "keep", reason: "ecosystem not handled (only github_actions)" };
  const bump = parseBump(pr.title);
  if (!bump) return { action: "keep", reason: "title not understood" };
  const pins = actionPins(workflowTexts, bump.dep);
  if (!pins.length) return { action: "close", reason: `${bump.dep} is no longer used on vercel`, bump };
  if (pins.some((p) => p.version === null)) return { action: "keep", reason: `${bump.dep}: a pin without a version comment`, bump };
  const cmp = pins.map((p) => compareVersions(p.version, bump.to));
  if (cmp.some((c) => c === null)) return { action: "keep", reason: "version not comparable", bump };
  if (cmp.every((c) => c >= 0)) return { action: "close", reason: `vercel already pins ${bump.dep} ${[...new Set(pins.map((p) => p.version))].join("/")} (>= ${bump.to})`, bump };
  return { action: "keep", reason: `still needed: vercel pins ${[...new Set(pins.map((p) => p.version))].join("/")} < ${bump.to}`, bump };
}

/** Workflows plus local composite actions (.github/actions/<name>/action.yml), which can pin actions too. */
export function readWorkflows(root) {
  const dir = join(root, ".github", "workflows");
  const texts = readdirSync(dir).filter((f) => /\.ya?ml$/.test(f)).map((f) => readFileSync(join(dir, f), "utf8"));
  const actions = join(root, ".github", "actions");
  if (existsSync(actions)) {
    for (const d of readdirSync(actions, { withFileTypes: true })) {
      if (!d.isDirectory()) continue;
      for (const name of ["action.yml", "action.yaml"]) if (existsSync(join(actions, d.name, name))) texts.push(readFileSync(join(actions, d.name, name), "utf8"));
    }
  }
  return texts;
}

if (process.argv[1] && import.meta.filename === process.argv[1]) {
  const { ghGetAsync, repoFromArgs } = await import("./github-read.mjs");
  const args = process.argv.slice(2);
  const repo = repoFromArgs(args);
  const root = args.includes("--root") ? args[args.indexOf("--root") + 1] : process.cwd();
  const switchOn = process.env.MJU_DEPENDABOT_CLEANUP === "on";
  const tip = (await ghGetAsync(`repos/${repo}/git/ref/heads/vercel`)).object.sha;
  const local = execFileSync("git", ["-C", root, "rev-parse", "HEAD"], { encoding: "utf8" }).trim();
  const apply = args.includes("--apply") && switchOn && local === tip;
  const texts = readWorkflows(root);
  const open = await ghGetAsync(`repos/${repo}/pulls?state=open`, { maxPages: 2 });
  const lines = [];
  for (const pr of open.filter((p) => p.user?.login === "dependabot[bot]")) {
    const j = judge(pr, texts);
    if (j.action === "close" && apply) {
      const { closeSuperseded } = await import("./github-write.mjs");
      closeSuperseded(repo, pr, `자동 정리: ${j.reason}. \`vercel\` ${tip.slice(0, 7)} 기준으로 이 PR은 필요 없어 닫습니다(scripts/ci/dependabot-cleanup.mjs). 다시 필요하면 reopen 하세요. (자동화: .github/workflows/dependabot-cleanup.yml)`);
      lines.push(`#${pr.number} closed: ${j.reason}`);
    } else lines.push(`#${pr.number} ${j.action}${j.action === "close" ? " (dry run)" : ""}: ${j.reason}`);
  }
  if (!lines.length) lines.push("open Dependabot PR 없음");
  if (args.includes("--apply") && !switchOn) lines.push("dry run: repository variable MJU_DEPENDABOT_CLEANUP is not 'on'");
  if (args.includes("--apply") && local !== tip) lines.push(`dry run: ${root} is at ${local.slice(0, 7)}, not the vercel tip ${tip.slice(0, 7)}`);
  console.log(lines.join("\n"));
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, ["### Dependabot cleanup", "", ...lines.map((l) => `- ${l}`), ""].join("\n"));
}
