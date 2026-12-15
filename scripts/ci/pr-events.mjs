#!/usr/bin/env node
/**
 * Event-only PR watcher (docs/operations/TOKEN-EFFICIENCY.md §2). Ported from YachtLab scripts/ci/pr-events.mjs.
 * A plain program, no model calls, read-only.
 *
 *   node scripts/ci/pr-events.mjs once  [--agent-only]
 *   node scripts/ci/pr-events.mjs watch [--loop SEC] [--max-minutes M] [--agent-only]
 *
 * Why: an agent that re-reads PR/CI state every few minutes pays its whole context on every turn to learn nothing
 * changed. Prefer the session's PR subscription (subscribe_pr_activity) for PRs the thread owns; use `watch` as a
 * background Monitor when one thread must follow several PRs. It prints one line ONLY when a PR's situation changes.
 * ACT = someone must do something (author fix, verification record, owner merge); INFO otherwise (hidden by
 * --agent-only). The loop is this program's, not the agent's: minimum 120 s, stops after --max-minutes (default 180).
 */
import { loadOpen } from "./merge-watch.mjs";
import { primaryCause, ACT_CAUSES } from "./merge-queue.mjs";
import { repoFromArgs } from "./github-read.mjs";

export function snapshot(results) {
  const snap = {};
  for (const r of results) {
    const { cause, codes } = primaryCause(r);
    snap[r.number] = { head: String(r.head ?? "").slice(0, 7), cause, codes: [...codes].sort().join(","), title: String(r.title ?? "").slice(0, 50) };
  }
  return snap;
}

/** Events between two snapshots. `prev` null = first pass (baseline only). */
export function diffSnapshots(prev, next) {
  if (!prev) return [];
  const ev = [];
  for (const [n, now] of Object.entries(next)) {
    const was = prev[n];
    if (!was) { ev.push({ pr: n, level: ACT_CAUSES.has(now.cause) ? "ACT" : "INFO", text: `new ${now.title} [${now.cause}${now.codes ? ": " + now.codes : ""}]` }); continue; }
    if (was.cause === now.cause && was.codes === now.codes && was.head === now.head) continue;
    const parts = [];
    if (was.head !== now.head) parts.push(`head ${was.head}->${now.head}`);
    if (was.cause !== now.cause || was.codes !== now.codes) parts.push(`${was.cause}->${now.cause}${now.codes ? " (" + now.codes + ")" : ""}`);
    ev.push({ pr: n, level: ACT_CAUSES.has(now.cause) ? "ACT" : "INFO", text: `${now.title} ${parts.join("; ")}` });
  }
  for (const [n, was] of Object.entries(prev)) if (!next[n]) ev.push({ pr: n, level: "INFO", text: `closed or merged (${was.title})` });
  return ev;
}

export const formatEvent = (e, now = new Date()) => `${now.toISOString().slice(11, 19)} ${e.level} #${e.pr} ${e.text}`;

if (process.argv[1] && import.meta.filename === process.argv[1]) {
  const args = process.argv.slice(2);
  const cmd = args[0];
  const repo = repoFromArgs(args);
  const agentOnly = args.includes("--agent-only");
  const loopSec = Math.max(120, Number(args[args.indexOf("--loop") + 1]) || 180);
  const maxMin = args.includes("--max-minutes") ? Number(args[args.indexOf("--max-minutes") + 1]) : 180;
  if (cmd !== "watch" && cmd !== "once") { console.error("usage: pr-events.mjs once|watch [--loop SEC] [--max-minutes M] [--agent-only]"); process.exit(2); }
  const until = Date.now() + maxMin * 60000;
  let prev = null;
  for (;;) {
    try {
      const { results } = await loadOpen(repo);
      const next = snapshot(results);
      if (!prev) console.log(`${new Date().toISOString().slice(11, 19)} BASE ${Object.keys(next).length} open PR(s); ACT=${Object.entries(next).filter(([, s]) => ACT_CAUSES.has(s.cause)).map(([n, s]) => `#${n}:${s.cause}`).join(" ") || "none"}`);
      for (const e of diffSnapshots(prev, next)) if (!agentOnly || e.level === "ACT") console.log(formatEvent(e));
      prev = next;
    } catch (err) {
      console.log(`${new Date().toISOString().slice(11, 19)} WARN read failed: ${String(err.message).split("\n")[0].slice(0, 120)}`);
    }
    if (cmd === "once" || Date.now() + loopSec * 1000 > until) break;
    await new Promise((r) => setTimeout(r, loopSec * 1000));
  }
}
