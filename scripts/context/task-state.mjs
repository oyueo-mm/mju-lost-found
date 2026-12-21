#!/usr/bin/env node
/**
 * MJU Find task-state records (docs/tasks/README.md). Ported from YachtLab scripts/context/task-state.mjs
 * (schema yachtlab-task-v1 → mju-find-task-v1, Pages/Worker delivery → Preview/Production, OWNER → 소유자).
 *
 * One JSON file per task: docs/tasks/<ID>.json. A thread edits only its own file; the file travels with the branch.
 * A new thread resumes from the record without the old conversation.
 *
 *   check [dir]            validate every record (verify.sh runs this; no network)
 *   list [dir]             table of records on this checkout
 *   resume <ID> [--json]   start/resume checklist: priority, risk, model, scope, verification, approvals, waits, next
 *   waiting [--json]       active tasks by wait kind; only user_action items go to the owner (one batched report)
 *   models [dir]           model/effort assignment counts (from records: an estimate, not measured usage)
 *   remote [--json]        newest record per task across origin branches (needs `git fetch`)
 *
 * Records are public (public repository): no secrets, personal data, cookies or private reports.
 */
import { readFileSync, readdirSync, existsSync } from "node:fs";
import { execFileSync } from "node:child_process";
import path from "node:path";

export const TASK_DIR = "docs/tasks";
export const SCHEMA = "mju-find-task-v1";
export const STATUSES = ["planned", "in_progress", "blocked", "review", "done", "abandoned"];
export const ACTIVE = new Set(["planned", "in_progress", "blocked", "review"]);
export const PRIORITIES = ["P0", "P1", "P2", "P3"];
export const RISK_LEVELS = ["low", "medium", "high"];
/** Records written before 2026-12-21. New records name a `role` of docs/operations/model-registry.json instead. */
export const MODEL_TIERS = ["opus-xhigh", "opus-high", "opus-medium", "sonnet-medium", "sonnet-low", "haiku-low"];
export const OUTCOMES = ["success", "partial", "failed"];
export const MODEL_VERIFIED = ["confirmed", "unverifiable", "mismatch"];
export const USAGE_STATES = ["ok", "warning", "limit", "unknown"];
export const TEST_RESULTS = ["pass", "fail", "skipped", "not_run"];
export const VERIFY_STATES = ["not_needed", "pending", "passed", "failed"];
export const APPROVAL_STATES = ["not_needed", "pending", "approved", "rejected"];
export const MERGE_STATES = ["not_applicable", "waiting", "ready", "merged"];
export const DEPLOY_TARGETS = ["none", "preview", "production"];
export const DEPLOY_STATES = ["not_applicable", "pending", "blocked", "deployed", "rolled_back"];
export const WAIT_KINDS = ["ci", "external_reply", "dependency", "user_action"];

const ID = /^[A-Z][A-Z0-9]*(?:-[A-Z0-9]+)*$/;
const SHA = /^[0-9a-f]{7,40}$/;
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?Z$/;
export const MAX_CLOCK_SKEW_MS = 10 * 60 * 1000;
// Cheap guard against pasting private material into a public record. Not a secret scanner.
const PRIVATE = [/\/mnt\/project-files\//i, /\bghp_[A-Za-z0-9]{20,}/, /\bgithub_pat_[A-Za-z0-9_]{20,}/, /\bsk-[A-Za-z0-9-]{20,}/, /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
  /\b[A-Z0-9_]*(?:TOKEN|SECRET|API_KEY|PASSWORD)\s*[=:]\s*['"]?[A-Za-z0-9_\-.]{12,}/, /postgres(?:ql)?:\/\/[^\s@/]+:[^\s@/]+@/, /\beyJ[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{10,}/, /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/,
  /\bsb_secret_[A-Za-z0-9_-]{10,}/, /(?<!\d)01[016789][- .]?\d{3,4}[- .]?\d{4}(?!\d)/, /(학번|student[_ ]?id)\s*[:=]?\s*\d{6,10}/i];

const isStr = (v) => typeof v === "string" && v.trim().length > 0;
const strList = (v) => Array.isArray(v) && v.every(isStr);
const obj = (v) => v && typeof v === "object" && !Array.isArray(v);

/**
 * Problems in one record (empty = valid).
 * @param {any} r
 * @param {string | null} [file]
 * @param {number} [now]
 * @returns {string[]}
 */
export function validate(r, file = null, now = Date.now()) {
  const p = [];
  if (!obj(r)) return ["record is not an object"];
  if (r.schema !== SCHEMA) p.push(`schema must be "${SCHEMA}"`);
  if (!isStr(r.id) || !ID.test(r.id)) p.push("id must look like CLOUD-MIGRATION (capitals, digits, dashes)");
  else if (file && path.basename(file, ".json") !== r.id) p.push(`file name must be ${r.id}.json`);
  for (const k of ["goal", "thread", "checkpoint"]) if (!isStr(r[k])) p.push(`${k} is required`);
  if (!STATUSES.includes(r.status)) p.push(`status must be one of ${STATUSES.join(", ")}`);
  if (!PRIORITIES.includes(r.priority)) p.push(`priority must be one of ${PRIORITIES.join(", ")}`);
  if (!RISK_LEVELS.includes(r.risk)) p.push(`risk must be one of ${RISK_LEVELS.join(", ")}`);
  if (!isStr(r.updated_at) || !ISO.test(r.updated_at)) p.push("updated_at must be an ISO UTC time like 2026-12-08T06:00:00Z");
  else if (Date.parse(r.updated_at) > now + MAX_CLOCK_SKEW_MS) p.push("updated_at is in the future: use the real time");
  if (r.branch !== null && !isStr(r.branch)) p.push("branch must be a branch name or null");
  if (!Array.isArray(r.prs) || !r.prs.every((n) => Number.isInteger(n) && n > 0)) p.push("prs must be a list of PR numbers");
  if (r.head !== null && !(isStr(r.head) && SHA.test(r.head))) p.push("head must be a commit SHA or null");
  for (const k of ["depends_on", "remaining", "next_steps"]) if (!strList(r[k])) p.push(`${k} must be a list of strings`);
  if (Array.isArray(r.depends_on) && r.depends_on.some((d) => !ID.test(d))) p.push("depends_on entries must be task ids");
  if (!obj(r.scope) || !strList(r.scope.files ?? null)) p.push("scope.files must list the main files/directories this task changes (coordination)");
  // model assignment and the check of the model actually running
  const a = r.model_assignment;
  if (!obj(a)) p.push("model_assignment is required");
  else {
    // whether the role exists in the registry is checked by modelPolicy.test.ts (this file holds no model policy)
    if (a.role !== undefined ? !/^[a-z]+(-[a-z]+)*$/.test(String(a.role)) : !MODEL_TIERS.includes(a.tier)) p.push("model_assignment.role is required (a role of docs/operations/model-registry.json)");
    const o = a.outcome;
    if (o !== undefined && o !== null) {
      if (!obj(o) || !OUTCOMES.includes(o.result) || !isStr(o.source)) p.push(`model_assignment.outcome needs result (${OUTCOMES.join("|")}) and source (실측/추정과 출처)`);
      else for (const k of ["rework_rounds", "defects_found", "minutes", "output_tokens"]) if (o[k] != null && !(Number.isInteger(o[k]) && o[k] >= 0)) p.push(`model_assignment.outcome.${k} must be a whole number, or null when not measured`);
    }
    for (const k of ["model", "effort", "rationale"]) if (!isStr(a[k])) p.push(`model_assignment.${k} is required`);
    if (!MODEL_VERIFIED.includes(a.verified)) p.push(`model_assignment.verified must be one of ${MODEL_VERIFIED.join(", ")}`);
    if (a.usage_state !== undefined && !USAGE_STATES.includes(a.usage_state)) p.push(`model_assignment.usage_state must be one of ${USAGE_STATES.join(", ")}`);
    if (a.escalations !== undefined && !(Array.isArray(a.escalations) && a.escalations.every((e) => obj(e) && isStr(e.from) && isStr(e.to) && isStr(e.why)))) p.push("model_assignment.escalations needs {from, to, why}");
  }
  if (!Array.isArray(r.tests)) p.push("tests must be a list");
  else r.tests.forEach((t, i) => {
    if (!obj(t) || !isStr(t.name) || !TEST_RESULTS.includes(t.result)) p.push(`tests[${i}] needs name and result (${TEST_RESULTS.join("|")})`);
    if (t?.sha != null && !SHA.test(t.sha)) p.push(`tests[${i}].sha must be a commit SHA`);
  });
  const v = r.verification;
  if (!obj(v) || !VERIFY_STATES.includes(v.status) || !isStr(v.scope)) p.push(`verification needs scope and status (${VERIFY_STATES.join("|")})`);
  else {
    if (v.sha != null && !/^[0-9a-f]{40}$/.test(v.sha)) p.push("verification.sha must be the full 40-hex commit");
    if (v.status === "passed" && !v.sha) p.push("verification.sha is required when passed (a result counts for one commit only)");
    if (r.risk !== "low" && v.status === "not_needed") p.push("verification cannot be not_needed for medium/high risk");
  }
  if (!Array.isArray(r.approvals)) p.push("approvals must be a list");
  else r.approvals.forEach((x, i) => {
    if (!obj(x) || !isStr(x.item) || !APPROVAL_STATES.includes(x.state)) p.push(`approvals[${i}] needs item and state (${APPROVAL_STATES.join("|")})`);
    else if (x.state === "approved" && !isStr(x.basis)) p.push(`approvals[${i}].basis is required when approved (who approved, where, when)`);
  });
  const m = r.merge;
  if (!obj(m) || !MERGE_STATES.includes(m.state)) p.push(`merge.state must be one of ${MERGE_STATES.join(", ")}`);
  else if (m.state === "waiting" && !isStr(m.blocked_by)) p.push("merge.blocked_by is required while waiting");
  const d = r.deploy;
  if (!obj(d) || !DEPLOY_TARGETS.includes(d.target) || !DEPLOY_STATES.includes(d.state)) p.push("deploy needs target (none|preview|production) and state");
  else if (d.state === "blocked" && !isStr(d.blocked_by)) p.push("deploy.blocked_by is required while blocked");
  if (r.wait !== undefined && r.wait !== null) {
    const w = r.wait;
    if (!obj(w) || !WAIT_KINDS.includes(w.kind) || !isStr(w.detail)) p.push(`wait needs kind (${WAIT_KINDS.join("|")}) and detail`);
    else {
      if (w.kind === "user_action" && !isStr(w.action)) p.push("wait.action is required for user_action (the minimal step the owner performs)");
      if (w.kind === "dependency" && !strList(w.on ?? null)) p.push("wait.on must list the task ids or PRs waited on");
      if (w.since != null && !ISO.test(w.since)) p.push("wait.since must be an ISO UTC time");
    }
    if (!ACTIVE.has(r.status)) p.push(`status "${r.status}" cannot carry a wait`);
  }
  if (r.status === "blocked" && !r.wait && !isStr(r.blocked_by)) p.push('status "blocked" needs wait or blocked_by');
  if (r.status === "done" && Array.isArray(r.remaining) && r.remaining.length) p.push('status "done" but remaining is not empty');
  if (!Array.isArray(r.decisions) || !r.decisions.every((x) => obj(x) && isStr(x.what) && isStr(x.why))) p.push("decisions must be a list of {what, why}");
  if (!obj(r.metrics) || !Number.isInteger(r.metrics.owner_questions) || !Number.isInteger(r.metrics.manual_interventions)) p.push("metrics needs owner_questions and manual_interventions (whole numbers)");
  else if (r.metrics.usage !== undefined && !isStr(r.metrics.usage)) p.push("metrics.usage must be a string (실측/미측정 and the source)");
  const text = JSON.stringify(r);
  for (const re of PRIVATE) if (re.test(text)) { p.push(`looks like private material (${re.source.slice(0, 24)}…): records are public`); break; }
  return p;
}

export function readDir(dir) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir).filter((f) => f.endsWith(".json")).sort().map((f) => {
    const file = path.join(dir, f);
    try { return { file, record: JSON.parse(readFileSync(file, "utf8")) }; }
    catch (e) { return { file, record: null, parseError: String(e.message ?? e) }; }
  });
}

/** Per-record problems plus duplicate ids and two active tasks on one branch. */
export function checkAll(entries, now = Date.now()) {
  const problems = [], ids = new Map(), branches = new Map();
  for (const { file, record, parseError } of entries) {
    if (parseError) { problems.push(`${file}: invalid JSON (${parseError})`); continue; }
    for (const q of validate(record, file, now)) problems.push(`${file}: ${q}`);
    if (record?.id) { if (ids.has(record.id)) problems.push(`${file}: duplicate id ${record.id}`); ids.set(record.id, file); }
    if (record?.branch && ACTIVE.has(record.status)) {
      if (branches.has(record.branch)) problems.push(`${file}: branch ${record.branch} already claimed by active task ${branches.get(record.branch)}`);
      branches.set(record.branch, record.id);
    }
  }
  return problems;
}

/** Start/resume checklist. Pure. */
export function resumeChecklist(r, all = []) {
  const a = r.model_assignment ?? {};
  const dep = (r.depends_on ?? []).map((id) => `${id}:${all.find((x) => x.id === id)?.status ?? "unknown"}`);
  const items = [
    ["작업·우선순위·위험도", `${r.id} ${r.priority ?? "?"} ${r.risk ?? "?"}`, !r.priority || !r.risk],
    ["목표", r.goal ?? "", !r.goal],
    ["모델·Effort", a.model ? `${a.model} ${a.effort} (${a.role ?? a.tier}, 실제 확인 ${a.verified})` : "", !a.model],
    ["변경 범위·선행 작업", `${(r.scope?.files ?? []).join(", ") || "?"} / ${dep.join(", ") || "없음"}`, !r.scope?.files?.length],
    ["브랜치·PR·HEAD", `${r.branch ?? "—"} ${(r.prs ?? []).map((n) => "#" + n).join(" ") || "—"} ${r.head ?? "—"}`, false],
    ["검증", r.verification ? `${r.verification.scope} → ${r.verification.status}${r.verification.sha ? ` @${r.verification.sha.slice(0, 7)}` : ""}` : "", !r.verification],
    ["승인", (r.approvals ?? []).map((x) => `${x.item}:${x.state}`).join(", ") || "없음", false],
    ["병합·배포", `${r.merge?.state ?? "?"}${r.merge?.blocked_by ? ` (${r.merge.blocked_by})` : ""} / ${r.deploy?.target ?? "?"} ${r.deploy?.state ?? "?"}`, !r.merge || !r.deploy],
    ["대기", r.wait ? `${r.wait.kind}: ${r.wait.detail}${r.wait.action ? ` → 소유자: ${r.wait.action}` : ""}` : "없음", false],
    ["체크포인트", r.checkpoint ?? "", !r.checkpoint],
    ["다음 단계", r.next_steps?.[0] ?? "", !r.next_steps?.length],
    ["사용량", r.metrics?.usage ?? "미측정", false],
  ].map(([key, value, missing]) => ({ key, value, missing }));
  return { id: r.id, status: r.status, items, missing: items.filter((i) => i.missing).map((i) => i.key) };
}

/** Active records grouped by what they wait for. Pure. */
export function waitingView(records) {
  const groups = Object.fromEntries(WAIT_KINDS.map((k) => [k, []]));
  const blockedWithoutWait = [], finishedWithPending = [];
  for (const r of records) {
    if (!r) continue;
    if (ACTIVE.has(r.status)) {
      if (r.wait) groups[r.wait.kind]?.push({ id: r.id, detail: r.wait.detail, action: r.wait.action ?? null, since: r.wait.since ?? null });
      else if (r.status === "blocked") blockedWithoutWait.push(r.id);
    } else {
      const pend = (r.approvals ?? []).filter((x) => x?.state === "pending").map((x) => x.item);
      if (pend.length) finishedWithPending.push({ id: r.id, items: pend });
    }
  }
  return { groups, blocked_without_wait: blockedWithoutWait, finished_with_pending_approval: finishedWithPending };
}

export function modelStats(records) {
  const withA = records.filter((r) => r?.model_assignment);
  const by = (k) => withA.filter((r) => r.model_assignment[k] !== undefined).reduce((m, r) => ((m[r.model_assignment[k]] = (m[r.model_assignment[k]] ?? 0) + 1), m), {});
  const escalated = withA.filter((r) => r.model_assignment.escalations?.length).length;
  return { tasks: records.length, by_role: by("role"), by_tier: by("tier"), by_effort: by("effort"), by_verified: by("verified"), escalated, note: "작업 기록 기준 집계(추정). 실제 토큰 사용량이 아님" };
}

/** Ledgers every task updates (handover, roadmap, its own record): sharing them is expected, not a collision. */
export const SHARED_SCOPE = [/^docs\/operations\/handover\.md$/, /^docs\/ROADMAP\.md$/, /^docs\/tasks\/?/];

/** Pure. Two scope entries name the same file, or one is a directory holding the other. */
export function scopeOverlaps(a, b) {
  const norm = (p) => String(p ?? "").replace(/^\.\//, "").trim();
  const x = norm(a), y = norm(b);
  if (!x || !y || SHARED_SCOPE.some((re) => re.test(x) || re.test(y))) return false;
  const under = (f, dir) => (dir.endsWith("/") ? f.startsWith(dir) : f === dir || f.startsWith(`${dir}/`));
  return under(x, y) || under(y, x);
}

/**
 * Pure. Pairs of ACTIVE tasks whose scope.files overlap: the same core file changed by two threads at once
 * (conflicts, duplicate work — AGENTS.md "병렬"). One line per pair, naming the shared entries.
 */
export function scopeCollisions(records) {
  const act = (records ?? []).filter((r) => r?.id && ACTIVE.has(r.status) && Array.isArray(r.scope?.files));
  const out = [];
  for (let i = 0; i < act.length; i += 1) {
    for (let j = i + 1; j < act.length; j += 1) {
      const shared = act[i].scope.files.filter((a) => act[j].scope.files.some((b) => scopeOverlaps(a, b)));
      if (shared.length) out.push(`${act[i].id} ↔ ${act[j].id}: both change ${shared.slice(0, 3).join(", ")}${shared.length > 3 ? ` (+${shared.length - 3})` : ""} — sequence them or split the scope`);
    }
  }
  return out;
}

/** Newest record per id across branches, with duplicate-active, stale and scope-collision warnings. Pure. */
export function mergeView(sources) {
  const byId = new Map();
  for (const s of sources) if (s.record?.id) byId.set(s.record.id, [...(byId.get(s.record.id) ?? []), s]);
  const tasks = [], warnings = [];
  for (const [id, list] of [...byId].sort(([a], [b]) => a.localeCompare(b))) {
    list.sort((a, b) => String(b.record.updated_at).localeCompare(String(a.record.updated_at)) || a.ref.localeCompare(b.ref));
    const top = list[0];
    // Two threads running one task = two different branches CLAIMED in the record. A copy that other branches got by
    // merging vercel keeps the original claim, so it is not a second run (2026-12-17: the old per-ref count listed
    // up to 100 branches for PERMISSIONS-1, hiding real duplicates).
    const claims = [...new Set(list.filter((s) => ACTIVE.has(s.record.status) && s.ref !== "vercel").map((s) => s.record.branch || s.ref))];
    if (claims.length > 1) warnings.push(`${id}: active on several branches (${claims.join(", ")}) — possible duplicate run`);
    // A second thread that edits the record without changing `branch`: its last edit is reachable from neither the
    // claimed branch nor vercel (collectRemote sets isCopy from git ancestry; undefined = unknown, not reported).
    const foreign = [...new Set(list.filter((s) => ACTIVE.has(s.record.status) && s.ref !== "vercel" && s.isCopy === false).map((s) => s.ref))];
    if (foreign.length) warnings.push(`${id}: record edited on ${foreign.join(", ")}, outside its branch ${top.record.branch ?? "?"} — possible second writer`);
    if (top.commitsAfter > 0 && ACTIVE.has(top.record.status)) warnings.push(`${id}: ${top.commitsAfter} commit(s) on ${top.ref} after the record — check before resuming`);
    tasks.push({ id, ref: top.ref, status: top.record.status, branch: top.record.branch, prs: top.record.prs, head: top.record.head, updated_at: top.record.updated_at, next: top.record.next_steps?.[0] ?? "", scope: top.record.scope });
  }
  warnings.push(...scopeCollisions(tasks));
  return { tasks, warnings };
}

const tryGit = (args) => { try { return execFileSync("git", args, { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], maxBuffer: 64 << 20 }).trim(); } catch { return null; } };

export function collectRemote(remote = "origin") {
  const refs = (tryGit(["for-each-ref", "--format=%(refname:short)", `refs/remotes/${remote}`]) ?? "").split("\n").filter((r) => r && !r.endsWith("/HEAD") && r !== remote);
  const sources = [];
  for (const ref of refs) {
    for (const f of (tryGit(["ls-tree", "--name-only", `${ref}:${TASK_DIR}`]) ?? "").split("\n").filter((x) => x.endsWith(".json"))) {
      let record = null;
      try { record = JSON.parse(tryGit(["show", `${ref}:${TASK_DIR}/${f}`]) ?? ""); } catch { continue; }
      const at = tryGit(["log", "-1", "--format=%H", ref, "--", `${TASK_DIR}/${f}`]);
      const short = ref.replace(`${remote}/`, "");
      // a copy = the record's last edit is already on its claimed branch or on vercel (it arrived by a merge)
      const reach = (target) => at !== null && tryGit(["merge-base", "--is-ancestor", at, `${remote}/${target}`]) !== null;
      const isCopy = !record?.branch || short === record.branch || reach(record.branch) || reach("vercel");
      sources.push({ ref: short, record, commitsAfter: at ? Number(tryGit(["rev-list", "--count", `${at}..${ref}`]) ?? 0) : 0, isCopy });
    }
  }
  return sources;
}

function table(rows) {
  const esc = (s) => String(s ?? "").replace(/\|/g, "\\|").replace(/\r?\n/g, " ");
  return ["| 작업 | 상태 | 브랜치 | PR | HEAD | 갱신 | 다음 단계 |", "|---|---|---|---|---|---|---|",
    ...rows.map((t) => `| ${esc(t.id)} | ${esc(t.status)} | ${esc(t.branch ?? "—")} | ${(t.prs ?? []).map((n) => "#" + n).join(" ") || "—"} | ${esc(String(t.head ?? "—").slice(0, 7))} | ${esc(t.updated_at)} | ${esc(t.next)} |`)].join("\n");
}

if (process.argv[1] && import.meta.filename === process.argv[1]) {
  const [cmd = "check", ...rest] = process.argv.slice(2);
  const json = rest.includes("--json");
  const dir = cmd === "resume" ? TASK_DIR : rest.find((a) => !a.startsWith("--")) ?? TASK_DIR;
  const records = () => readDir(dir).filter((e) => e.record).map((e) => e.record);
  if (cmd === "check") {
    const entries = readDir(dir);
    const problems = checkAll(entries);
    if (problems.length) { console.error(problems.join("\n")); process.exit(1); }
    console.log(`TASK_STATE_OK ${entries.length} record(s) in ${dir}`);
  } else if (cmd === "list") console.log(table(records().map((r) => ({ ...r, next: r.next_steps?.[0] ?? "" }))));
  else if (cmd === "models") console.log(JSON.stringify(modelStats(records()), null, 2));
  else if (cmd === "resume") {
    const id = rest.find((a) => !a.startsWith("--"));
    const all = records();
    const rec = all.find((x) => x.id === id);
    if (!rec) { console.error(`no record ${id} in ${TASK_DIR}. Try \`remote\` for other branches.`); process.exit(1); }
    const out = resumeChecklist(rec, all);
    if (json) console.log(JSON.stringify(out, null, 2));
    else {
      console.log(`# ${out.id} (${out.status}) — 시작·재개 확인 (docs/operations/AI-RESOURCE-POLICY.md §3)`);
      for (const i of out.items) console.log(`${i.missing ? "✗" : "✓"} ${i.key}: ${i.value || "미기록"}`);
      console.log(`\n${out.missing.length ? `채울 항목: ${out.missing.join(", ")}. ` : ""}실제 실행 모델은 get_session(session_context.model, last_served_model)으로 확인하고 verified에 적는다.`);
    }
  } else if (cmd === "waiting") {
    const view = waitingView(records());
    if (json) console.log(JSON.stringify(view, null, 2));
    else {
      const label = { ci: "CI 대기", external_reply: "외부 응답 대기", dependency: "선행 작업 대기", user_action: "사용자 조작 대기(총괄이 모아서 보고)" };
      for (const k of WAIT_KINDS) {
        console.log(`## ${label[k]} (${view.groups[k].length})`);
        for (const w of view.groups[k]) console.log(`- ${w.id}: ${w.detail}${w.action ? ` → ${w.action}` : ""}`);
      }
      if (view.blocked_without_wait.length) console.log(`\n사유 없는 blocked: ${view.blocked_without_wait.join(", ")}`);
      if (view.finished_with_pending_approval.length) console.log(`끝난 작업의 미해소 승인: ${view.finished_with_pending_approval.map((x) => x.id).join(", ")}`);
    }
  } else if (cmd === "remote") {
    const view = mergeView(collectRemote());
    if (json) console.log(JSON.stringify(view, null, 2));
    else { console.log(table(view.tasks)); if (view.warnings.length) console.log("\n경고:\n- " + view.warnings.join("\n- ")); }
  } else { console.error("usage: task-state.mjs check|list|models|resume <ID>|waiting|remote [dir] [--json]"); process.exit(2); }
}
