#!/usr/bin/env node
/**
 * Token usage report from Claude Code session transcripts (docs/operations/TOKEN-EFFICIENCY.md §5).
 * Ported unchanged in logic from YachtLab scripts/context/token-usage.mjs. It prints counts only: no message text,
 * tool inputs or file contents leave the transcript (tool inputs are reduced to a hash for the repeat heuristic).
 *
 *   node scripts/context/token-usage.mjs <file-or-dir>... [--json] [--top N]
 *
 * Reads the *.jsonl transcripts a session writes (in a cloud thread: ~/.claude/projects/<cwd>/<session>.jsonl; on a
 * local machine: the same folder under the home directory). Everything printed is MEASURED from those files and
 * covers only the transcripts you pass in. It cannot see other sessions, the project total, or billing. An assistant
 * message is written once per content block, so calls are de-duplicated by the API request id.
 *
 * Per session: calls, input / cache-write / cache-read / output tokens, cache-read share, average and maximum context
 * per call, wall time, models, tool calls by name, and a HEURISTIC count of repeated identical tool calls (the polling
 * pattern the policy forbids). Repeated-call counts are a heuristic, not a verdict.
 * The cost driver is (calls x context size): a long thread that makes many small calls re-reads its whole context each time.
 */
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, basename } from "node:path";
import { createHash } from "node:crypto";

const num = (v) => (Number.isFinite(v) ? v : 0);

/**
 * Aggregate one transcript's text. Pure: no file access.
 * @returns {any}
 */
export function summarizeTranscript(text, name = "session") {
  const calls = new Map(); // requestId -> usage
  const tools = {};
  const repeats = new Map();
  const seenToolIds = new Set();
  let first = null, last = null, session = name;
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    let o;
    try { o = JSON.parse(line); } catch { continue; }
    if (o.timestamp) { first ??= o.timestamp; last = o.timestamp; }
    if (o.sessionId) session = o.sessionId;
    if (o.type !== "assistant" || !o.message) continue;
    const key = o.requestId ?? o.message.id ?? o.uuid;
    const u = o.message.usage;
    if (u && !calls.has(key)) calls.set(key, { u, model: o.message.model ?? "unknown", effort: o.effort ?? null });
    for (const c of Array.isArray(o.message.content) ? o.message.content : []) {
      if (c?.type !== "tool_use" || seenToolIds.has(c.id)) continue;
      seenToolIds.add(c.id);
      tools[c.name] = (tools[c.name] ?? 0) + 1;
      const sig = c.name + ":" + createHash("sha1").update(JSON.stringify(c.input ?? {})).digest("hex").slice(0, 12);
      repeats.set(sig, (repeats.get(sig) ?? 0) + 1);
    }
  }
  const efforts = {};
  for (const { effort } of calls.values()) if (effort) efforts[effort] = (efforts[effort] ?? 0) + 1;
  const s = { session, calls: calls.size, efforts, input: 0, cacheWrite: 0, cacheRead: 0, output: 0, maxContext: 0, models: {}, tools, first, last };
  for (const { u, model } of calls.values()) {
    const ctx = num(u.input_tokens) + num(u.cache_creation_input_tokens) + num(u.cache_read_input_tokens);
    s.input += num(u.input_tokens);
    s.cacheWrite += num(u.cache_creation_input_tokens);
    s.cacheRead += num(u.cache_read_input_tokens);
    s.output += num(u.output_tokens);
    s.maxContext = Math.max(s.maxContext, ctx);
    s.models[model] = (s.models[model] ?? 0) + 1;
  }
  const total = s.input + s.cacheWrite + s.cacheRead;
  s.cacheReadShare = total ? s.cacheRead / total : 0;
  s.avgContext = s.calls ? Math.round(total / s.calls) : 0;
  s.minutes = first && last ? Math.round((Date.parse(last) - Date.parse(first)) / 60000) : null;
  s.repeatedCalls = [...repeats.values()].filter((n) => n >= 3).reduce((a, n) => a + n, 0);
  return s;
}

export function mergeSummaries(list) {
  const t = { sessions: list.length, calls: 0, input: 0, cacheWrite: 0, cacheRead: 0, output: 0 };
  for (const s of list) for (const k of ["calls", "input", "cacheWrite", "cacheRead", "output"]) t[k] += s[k];
  const total = t.input + t.cacheWrite + t.cacheRead;
  t.cacheReadShare = total ? t.cacheRead / total : 0;
  return t;
}

function collect(path) {
  const st = statSync(path);
  if (st.isFile()) return path.endsWith(".jsonl") ? [path] : [];
  return readdirSync(path).flatMap((f) => collect(join(path, f)));
}

const fmt = (n) => (n >= 1e9 ? (n / 1e9).toFixed(2) + "G" : n >= 1e6 ? (n / 1e6).toFixed(2) + "M" : n >= 1e3 ? (n / 1e3).toFixed(1) + "k" : String(n));

export function render(list, top = 10) {
  const t = mergeSummaries(list);
  const lines = [
    `측정 범위: 전달한 transcript ${t.sessions}개만(프로젝트 전체·과금은 측정 불가)`,
    `합계: 호출 ${t.calls} · 입력 ${fmt(t.input)} · 캐시 쓰기 ${fmt(t.cacheWrite)} · 캐시 읽기 ${fmt(t.cacheRead)} (${(t.cacheReadShare * 100).toFixed(1)}%) · 출력 ${fmt(t.output)}`,
    "",
    "| 세션 | 호출 | 평균 컨텍스트 | 최대 컨텍스트 | 캐시 읽기 | 출력 | 분 | 반복 호출(휴리스틱) | 모델 |",
    "|---|---|---|---|---|---|---|---|---|",
  ];
  for (const s of [...list].sort((a, b) => b.cacheRead - a.cacheRead).slice(0, top))
    lines.push(`| ${String(s.session).slice(0, 8)} | ${s.calls} | ${fmt(s.avgContext)} | ${fmt(s.maxContext)} | ${fmt(s.cacheRead)} | ${fmt(s.output)} | ${s.minutes ?? "?"} | ${s.repeatedCalls} | ${Object.keys(s.models).join(",")} |`);
  return lines.join("\n");
}

if (process.argv[1] && import.meta.filename === process.argv[1]) {
  const args = process.argv.slice(2);
  const topIdx = args.indexOf("--top");
  const top = topIdx >= 0 ? Number(args[topIdx + 1]) || 10 : 10;
  const paths = args.filter((a, i) => !a.startsWith("--") && args[i - 1] !== "--top");
  if (!paths.length) { console.error("usage: token-usage.mjs <file-or-dir>... [--json] [--top N]"); process.exit(2); }
  const files = paths.flatMap(collect);
  const list = files.map((f) => summarizeTranscript(readFileSync(f, "utf8"), basename(f, ".jsonl")));
  console.log(args.includes("--json") ? JSON.stringify({ total: mergeSummaries(list), sessions: list }, null, 2) : render(list, top));
}
