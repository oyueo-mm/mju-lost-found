#!/usr/bin/env node
/**
 * Role-based model selection (docs/operations/AI-RESOURCE-POLICY.md). Model names live only in
 * docs/operations/model-registry.json; policy documents name roles. No network, no model calls: it cannot detect
 * new models or switch a running thread. It recommends what to pass when a thread is created.
 *
 *   check                      validate the registry against the floors below
 *   show                       role -> model/effort table
 *   select --role <role> [--risk low|medium|high] [--difficulty simple|normal|hard] [--retry N]
 *          [--context <tokens>] [--usage ok|warning|limit|unknown] [--exclude id,id] [--json]
 *   report [--json]            outcomes per model x role from docs/tasks, and where each canary stands
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { readDir, TASK_DIR } from "./task-state.mjs";

export const REGISTRY = "docs/operations/model-registry.json";
export const SCHEMA = "mju-find-models-v1";
export const EFFORTS = ["low", "medium", "high", "xhigh", "max"];
export const STATUSES = ["candidate", "canary", "active", "suspended", "retired"];
export const AVAILABILITY = ["confirmed", "declared", "unavailable"];

/**
 * Minimums the registry cannot lower: a better or cheaper model never relaxes verification or operations. They sit in
 * code, not in the registry, so editing the model list alone cannot weaken them.
 * @type {Record<string, {min_class: string, effort: string}>}
 */
export const FLOORS = {
  operations: { min_class: "frontier", effort: "medium" },
  verify: { min_class: "standard", effort: "medium" },
  "verify-deep": { min_class: "frontier", effort: "high" },
  security: { min_class: "frontier", effort: "high" },
};
const CLASSES = ["light", "standard", "frontier"];
/** Assumed when a model's context size is not recorded. */
const UNKNOWN_CONTEXT = 200000;

const isStr = (v) => typeof v === "string" && v.trim().length > 0;
const cls = (c) => CLASSES.indexOf(c);
const eff = (e) => EFFORTS.indexOf(e);

/**
 * "Claude Opus 5.6", "claude-opus-5-6[1m]" or a sentence holding the id -> "claude-opus-5-6"; null when absent.
 * @param {unknown} text
 * @returns {string | null}
 */
export function modelId(text) {
  const m = /claude[- ]([a-z]+)[- ](\d+)(?:[-.](\d{1,2}))?(?!\d)/i.exec(String(text ?? ""));
  return m ? `claude-${m[1].toLowerCase()}-${m[2]}${m[3] ? `-${m[3]}` : ""}` : null;
}

/**
 * Problems in the registry (empty = valid).
 * @param {any} reg
 * @returns {string[]}
 */
export function validateRegistry(reg) {
  if (reg?.schema !== SCHEMA) return [`schema must be "${SCHEMA}"`];
  const p = [];
  if (JSON.stringify(reg.classes) !== JSON.stringify(CLASSES)) p.push(`classes must be ${CLASSES.join(", ")}`);
  const models = Array.isArray(reg.models) ? reg.models : [];
  const roles = reg.roles ?? {};
  const ids = models.map((m) => m.id);
  if (new Set(ids).size !== ids.length) p.push("duplicate model id");
  for (const m of models) {
    const at = `models.${m.id}`;
    if (modelId(m.id) !== m.id) p.push(`${at}: id must be a plain model id`);
    if (cls(m.class) < 0) p.push(`${at}.class unknown`);
    if (!STATUSES.includes(m.status)) p.push(`${at}.status unknown`);
    if (m.efforts !== null && !(Array.isArray(m.efforts) && m.efforts.length && m.efforts.every((e) => eff(e) >= 0))) p.push(`${at}.efforts must be a list or null (unknown)`);
    if (m.context_tokens !== null && !Number.isInteger(m.context_tokens)) p.push(`${at}.context_tokens must be a number or null (unknown)`);
    if (!AVAILABILITY.includes(m.availability?.state) || !isStr(m.availability?.evidence)) p.push(`${at}.availability needs state and evidence`);
    if (typeof m.guarded_ok !== "boolean") p.push(`${at}.guarded_ok must be true or false`);
    else if (m.guarded_ok && !(m.status === "active" && m.availability?.state === "confirmed")) p.push(`${at}.guarded_ok needs an active model confirmed in this project`);
    if (m.status === "canary") {
      const c = m.canary;
      if (!Number.isInteger(c?.target) || c.target < 1 || !ids.includes(c.baseline) || !Array.isArray(c.roles) || !c.roles.length) p.push(`${at}.canary needs target, baseline and roles`);
      else for (const r of c.roles) if (!roles[r] || roles[r].guarded || FLOORS[r]) p.push(`${at}.canary.roles: ${r} is unknown or guarded`);
    }
  }
  for (const r of Object.keys(FLOORS)) if (!roles[r]) p.push(`roles.${r} is required`);
  for (const [name, r] of Object.entries(roles)) {
    if (cls(r.min_class) < 0 || eff(r.effort) < 0 || !isStr(r.label) || !isStr(r.needs) || !Number.isInteger(r.handoff_tokens) || typeof r.guarded !== "boolean") {
      p.push(`roles.${name} needs label, needs, min_class, effort, guarded, handoff_tokens`);
      continue;
    }
    const f = FLOORS[name];
    if (!f) continue;
    if (!r.guarded) p.push(`roles.${name} must stay guarded`);
    if (cls(r.min_class) < cls(f.min_class)) p.push(`roles.${name}.min_class is below the floor ${f.min_class}`);
    if (eff(r.effort) < eff(f.effort)) p.push(`roles.${name}.effort is below the floor ${f.effort}`);
  }
  if (!p.length) for (const name of Object.keys(roles)) if (select(reg, { role: name }).action === "hold") p.push(`roles.${name}: no usable model`);
  return p;
}

/**
 * Pure. Cheapest class that meets the role first; within a class, a canary still collecting results goes before the
 * registry order. A guarded role never takes a canary and never drops below its class or effort: with nothing left it
 * holds.
 * @param {any} reg
 * @param {{role: string, risk?: string, difficulty?: string, retry?: number, context?: number, usage?: string, exclude?: string[], trials?: Record<string, number>}} opt
 * @returns {{action: "use" | "defer" | "hold", role: string, model: string | null, effort: string | null, canary: boolean, fallbacks: {model: string, effort: string}[], reasons: string[]}}
 */
export function select(reg, { role, risk = "medium", difficulty = "normal", retry = 0, context = 0, usage = "unknown", exclude = [], trials = {} }) {
  const r = reg.roles?.[role];
  if (!r) throw new Error(`unknown role "${role}" (${Object.keys(reg.roles ?? {}).join(", ")})`);
  const reasons = [];
  let minClass = cls(r.min_class);
  let effort = eff(r.effort);
  const raise = (why) => { effort = Math.min(effort + 1, eff("xhigh")); reasons.push(`${why}: effort 한 단계 상향`); };
  if (retry >= 2 && minClass < cls("frontier")) { minClass += 1; reasons.push("2회 이상 실패: 모델 등급 상향"); }
  else if (retry >= 2) raise("2회 이상 실패, 이미 최고 등급(또 실패하면 작업을 나눈다)");
  else if (retry === 1) raise("1회 실패");
  else if (difficulty === "hard") raise("고난도");
  else if (difficulty === "simple" && !r.guarded && effort > 0) { effort -= 1; reasons.push("단순 작업: effort 한 단계 하향"); }

  const collecting = (m) => m.status === "canary" && (trials[m.id] ?? 0) < m.canary.target;
  const allowed = (m) => {
    if (exclude.includes(m.id) || m.availability.state === "unavailable" || cls(m.class) < minClass) return false;
    if (r.gate_family && !m.id.includes(r.gate_family)) return false;
    if (context > (m.context_tokens ?? UNKNOWN_CONTEXT) * 0.8) return false;
    if (r.guarded) return m.status === "active" && m.guarded_ok;
    return m.status === "active" || (m.status === "canary" && risk !== "high" && m.canary.roles.includes(role));
  };
  const order = (m) => cls(m.class) * 10 + (collecting(m) ? 0 : m.status === "active" ? 1 : 2);
  // the closest supported effort at or above the wanted one; a guarded role skips a model that only offers less
  const effortFor = (m) => {
    if (!m.efforts) return EFFORTS[effort];
    const sorted = [...m.efforts].sort((a, b) => eff(a) - eff(b));
    return sorted.find((e) => eff(e) >= effort) ?? (r.guarded ? null : sorted[sorted.length - 1]);
  };
  const picks = reg.models.filter(allowed).map((m, i) => ({ m, i, effort: effortFor(m) })).filter((x) => x.effort).sort((a, b) => order(a.m) - order(b.m) || a.i - b.i);
  if (context > r.handoff_tokens) reasons.push(`컨텍스트가 인계 기준 ${r.handoff_tokens / 1000}k를 넘음: 큰 모델보다 작업 기록 인계가 먼저`);
  if (!picks.length) return { action: "hold", role, model: null, effort: null, canary: false, fallbacks: [], reasons: [...reasons, "조건을 만족하는 모델 없음: 기준을 낮추지 않고 보류"] };

  const [top, ...rest] = picks;
  if (collecting(top.m)) reasons.push(`시험 적용 ${trials[top.m.id] ?? 0}/${top.m.canary.target}: 기준 모델 ${top.m.canary.baseline}`);
  if (top.m.availability.state === "declared") reasons.push("실제 응답 기록 없음: 시작 직후 get_session last_served_model로 확인");
  /** @type {"use" | "defer"} */
  let action = "use";
  if (usage === "limit") { action = "defer"; reasons.push("사용량 한도: 새 스레드를 만들지 않고 초기화 뒤 재개"); }
  else if (usage === "warning" && ["design", "implementation"].includes(role)) { action = "defer"; reasons.push("사용량 경고: 신규 구현보다 검증·병합 먼저"); }
  return { action, role, model: top.m.id, effort: top.effort, canary: top.m.status === "canary", fallbacks: rest.map((x) => ({ model: x.m.id, effort: String(x.effort) })), reasons };
}

const COUNTS = ["rework_rounds", "defects_found", "minutes", "output_tokens"];

/**
 * Pure. Outcomes per model x role from task records. A record without an outcome counts as an assignment only, and a
 * count nobody measured stays null (미측정), never 0.
 * @param {any[]} records
 * @returns {any[]}
 */
export function outcomeReport(records) {
  /** @type {Record<string, any>} */
  const rows = {};
  for (const r of records) {
    const a = r?.model_assignment;
    const id = modelId(a?.model);
    if (!id) continue;
    const role = a.role ?? a.tier;
    const x = (rows[`${id}|${role}`] ??= { model: id, role, assigned: 0, finished: 0, success: 0, partial: 0, failed: 0, ...Object.fromEntries(COUNTS.map((k) => [k, null])) });
    x.assigned += 1;
    if (!a.outcome) continue;
    x.finished += 1;
    x[a.outcome.result] += 1;
    for (const k of COUNTS) if (a.outcome[k] != null) x[k] = (x[k] ?? 0) + a.outcome[k];
  }
  return Object.values(rows).sort((a, b) => a.model.localeCompare(b.model) || a.role.localeCompare(b.role));
}

/**
 * Where each canary stands. A suggestion: the operations model compares with the baseline and edits the registry in a PR.
 * @param {any} reg
 * @param {any[]} rows
 */
export function canaryVerdicts(reg, rows) {
  return reg.models.filter((m) => m.status === "canary").map((m) => {
    const mine = rows.filter((x) => x.model === m.id && m.canary.roles.includes(x.role));
    const sum = (k) => mine.reduce((n, x) => n + x[k], 0);
    const trials = sum("finished"), failed = sum("failed"), success = sum("success");
    const verdict = failed >= 2 ? "suspend" : trials < m.canary.target ? "collect" : failed === 0 && success >= m.canary.target - 1 ? "review-for-active" : "keep-baseline";
    return { model: m.id, baseline: m.canary.baseline, trials, target: m.canary.target, success, failed, verdict };
  });
}

export const loadRegistry = (root = process.cwd()) => JSON.parse(readFileSync(path.join(root, REGISTRY), "utf8"));

if (process.argv[1] && import.meta.filename === process.argv[1]) {
  const [cmd = "show", ...args] = process.argv.slice(2);
  const root = path.resolve(import.meta.dirname, "../..");
  const fail = (msg, code = 2) => { console.error(msg); process.exit(code); };
  const opt = (k, d) => (args.includes(`--${k}`) ? args[args.indexOf(`--${k}`) + 1] : d);
  const choice = (k, allowed, d) => { const v = opt(k, d); if (!allowed.includes(v)) fail(`--${k} must be one of ${allowed.join(", ")}`); return v; };
  const count = (k) => { const v = Number(opt(k, "0")); if (!Number.isInteger(v) || v < 0) fail(`--${k} must be a whole number`); return v; };

  const reg = loadRegistry(root);
  const problems = validateRegistry(reg);
  if (problems.length) fail(problems.join("\n"), 1);
  const rows = outcomeReport(readDir(path.join(root, TASK_DIR)).map((e) => e.record).filter(Boolean));
  const verdicts = canaryVerdicts(reg, rows);
  const trials = Object.fromEntries(verdicts.map((v) => [v.model, v.trials]));

  if (cmd === "check") console.log(`MODEL_REGISTRY_OK ${reg.models.length} model(s), ${Object.keys(reg.roles).length} role(s)`);
  else if (cmd === "show") {
    console.log("| 역할 | 용도 | 모델 | Effort | 대체 순서 | 인계 |\n|---|---|---|---|---|---|");
    for (const [name, r] of Object.entries(reg.roles)) {
      const s = select(reg, { role: name, trials });
      console.log(`| ${name} | ${r.label} | ${s.model}${s.canary ? " (시험)" : ""} | ${s.effort} | ${s.fallbacks.map((f) => f.model).join(" → ") || "없음: 보류"} | ~${r.handoff_tokens / 1000}k |`);
    }
  } else if (cmd === "select") {
    const s = select(reg, {
      role: choice("role", Object.keys(reg.roles), ""),
      risk: choice("risk", ["low", "medium", "high"], "medium"),
      difficulty: choice("difficulty", ["simple", "normal", "hard"], "normal"),
      usage: choice("usage", ["ok", "warning", "limit", "unknown"], "unknown"),
      retry: count("retry"),
      context: count("context"),
      exclude: String(opt("exclude", "") ?? "").split(",").filter(Boolean),
      trials,
    });
    if (args.includes("--json")) console.log(JSON.stringify(s, null, 2));
    else console.log([`${s.action}: ${s.model ?? "—"} ${s.effort ?? ""}${s.canary ? " (시험 적용)" : ""}`, `대체: ${s.fallbacks.map((f) => `${f.model} ${f.effort}`).join(" → ") || "없음"}`, ...s.reasons.map((x) => `- ${x}`)].join("\n"));
  } else if (cmd === "report") {
    if (args.includes("--json")) console.log(JSON.stringify({ rows, canaries: verdicts }, null, 2));
    else {
      const n = (v) => v ?? "미측정";
      console.log("| 모델 | 역할 | 배정 | 성공/부분/실패 | 재작업 | 찾은 결함 | 분 | 출력 토큰 |\n|---|---|---|---|---|---|---|---|");
      for (const x of rows) console.log(`| ${x.model} | ${x.role} | ${x.assigned} | ${x.finished ? `${x.success}/${x.partial}/${x.failed}` : "미기록"} | ${n(x.rework_rounds)} | ${n(x.defects_found)} | ${n(x.minutes)} | ${n(x.output_tokens)} |`);
      for (const v of verdicts) console.log(`${v.model}: 시험 ${v.trials}/${v.target}, 판정 ${v.verdict} (기준 ${v.baseline})`);
    }
  } else fail("usage: model-policy.mjs check|show|select|report");
}
