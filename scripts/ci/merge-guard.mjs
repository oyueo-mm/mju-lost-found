#!/usr/bin/env node
/**
 * Merge guard for MJU Find (docs/operations/AUTO-MERGE.md). Ported from YachtLab merge-guard (DEVOPS-5) and extended:
 * here the guard is also the REQUIRED status `merge-guard` on `vercel`, so GitHub itself refuses to merge a head commit
 * the rules below have not cleared, whoever clicks or whatever auto-merge does.
 *
 * Decision for one PR head (pure, `guardDecision`):
 *   success  merge-readiness says ready AND the PR may merge without the owner (risk low/medium, no policy file,
 *            author oyueo-mm). Auto-merge may finish.
 *   pending  waiting (CI running, verification missing/stale/weaker, GitHub computing) OR owner merge required
 *            (risk high, policy files, other author). The owner merges those with the ruleset bypass, as today.
 *   failure  a blocker (conflict, failed CI, failed verification, open blockers, draft, hold label, wrong base).
 * When auto-merge is on and the PR no longer qualifies (including a new head whose CI has not finished), the guard
 * turns auto-merge OFF (belt and braces: it does not rely on how GitHub treats the owner's bypass inside auto-merge).
 * Owner-merge reasons: risk high, policy files, task-record approval lines, author other than oyueo-mm.
 *
 * Usage:
 *   node scripts/ci/merge-guard.mjs --pr <n>   [--apply] [--repo owner/name]
 *   node scripts/ci/merge-guard.mjs --sha <40> [--apply]      every open same-repo PR whose head is that commit
 * Writes happen only with --apply AND env MJU_MERGE_GUARD=on (repository variable, set by the owner when the
 * permission change is applied). Otherwise it prints what it would write (dry run). Fork PRs are never written to:
 * no status means the required check is missing, which blocks the merge (fail-closed).
 */
import { appendFileSync } from "node:fs";
import { dependsOn, evaluate } from "./merge-readiness.mjs";
import { auditWorkflow, WORKFLOW_DIR } from "./workflow-audit.mjs";
import { delegationOn, describeDelegation, evaluateDelegation, loadDelegationInput, manifestIssues, privacyReviewReasons, requiredAttests, reservedReasons, splitOwnerReasons } from "./delegation.mjs";

/**
 * Readiness waits that may still be open when auto-merge is switched on (or kept on). CI is NOT among them: until the
 * behaviour is confirmed in practice (AUTO-MERGE.md 4-2) — GitHub does not apply the owner's ruleset bypass inside auto-merge —
 * auto-merge is enabled only after `verify` succeeded on the current head, and a new push turns it off again.
 */
export const ENABLE_WAITS = new Set(["mergeable-unknown"]);
// delegation codes that only say a record for a delegated merge is missing; moot once the PR goes to the owner
// (security-missing only with a current-head independent security review: guardDecision)
const MOOT_WHEN_ESCALATED = /^ops:(decision-missing|decision-model|decision-before-review|attest-missing:)/;
/** PR authors whose PRs may merge without the owner. Agent sessions push and open PRs as the owner account. */
export const AUTO_AUTHORS = new Set(["oyueo-mm"]);
/** Policy text that changes what agents may do or how delivery is gated: always the owner's merge, whatever its risk. */
export const OWNER_MERGE_PATHS = [
  /^(AGENTS|CLAUDE)\.md$/,
  /^docs\/CI_CD\.md$/,
  /^docs\/operations\/(DELIVERY-POLICY|AI-RESOURCE-POLICY|TOKEN-EFFICIENCY|AUTO-MERGE|PREVIEW-ISOLATION|DECISION-AUTHORITY)\.md$/,
];

/**
 * Preview isolation (docs/operations/PREVIEW-ISOLATION.md 4장). Once the owner's setup tool has proven the boundary
 * (Preview deploys to its own Vercel project with a token denied the Production project; no Production credential in
 * GitHub) it sets the repository variable MJU_PREVIEW_ISOLATION=on. Then a HIGH-risk APPLICATION change (auth, admin,
 * DB schema/migrations...) may merge into `vercel` without the owner, still only with a current high verification
 * record (merge-readiness). These paths stay the owner's merge even then: they define the deploy boundary, the
 * supply chain or the agents' own guard, so an agent must not be able to widen them from inside Preview.
 */
export const INFRA_PATHS = [
  /^\.github\//,
  /^\.claude\//,
  /^scripts\/(ci|deployments|cloud|backup|db)\//,
  /(^|\/)package\.json$/,
  /^(package-lock|npm-shrinkwrap)\.json$/,
  /(^|\/)node_modules(\/|$)/,
  /^(\.vercelignore|\.npmrc)$/,
  /^vercel\.(json|ts|mts|js|mjs|cjs|toml)$/,
  /^next\.config\.ts$/,
  /^prisma7?\.config\.ts$/,
  /(^|\/)\.env/,
  /^certs\//,
  /^src\/lib\/devstats\/vercelDeployment\.mjs$/,
  /^src\/lib\/db\/accessPolicy\.mjs$/,
  // imported by prisma7.config.ts: runs in the Preview migrate step and in the owner's Production migrations
  /^src\/lib\/db\/tls\.ts$/,
  // helpers the agent's permission guard runs without asking, with the owner's GitHub token
  /^scripts\/(dev|context)\//,
];

/** The production branch counts as protected only with these rules in force (the setup's ruleset). */
export const PRODUCTION_RULES = ["deletion", "non_fast_forward", "pull_request"];

/** Pure: the switch as the workflow (env) or a caller sees it. Anything but exactly "on" is off. */
export const isolationOn = (value) => value === "on";

export const TASK_RECORD = /^docs\/tasks\/[^/]+\.json$/;

/**
 * Irreversible data changes stay the owner's merge whatever else is true (2026-12-16 owner policy). Migrations are
 * applied to the Preview DB by the Preview deploy and later, with the owner's approval, to Production: a migration that
 * drops, rewrites or deletes data, changes DB privileges/RLS, or edits/removes an already-written migration must not
 * merge on an agent's verification alone.
 *
 * Allow-list, not block-list (fail-closed, PR #81 verification): a new migration merges without the owner only when
 * EVERY statement is one of the additive forms in ADDITIVE_SQL. Anything else (DROP in any spelling, UPDATE/DELETE/
 * MERGE, RENAME, type changes, functions, triggers, DO blocks, GRANT/REVOKE/ROLE, RLS, ...) is the owner's. SQL that
 * cannot be tokenized for sure (dollar quotes, unterminated strings or comments) is the owner's too.
 */
export const MIGRATION_SQL = /^prisma\/migrations\/.+\.sql$/;

const IDENT = String.raw`(?:"I"|[A-Z_][A-Z0-9_$]*)(?:\."I"|\.[A-Z_][A-Z0-9_$]*)?`;
/** Whole statements (normalized: comments removed, strings → '', quoted identifiers → "I", upper case, single spaces). */
export const ADDITIVE_SQL = [
  new RegExp(String.raw`^CREATE TABLE (IF NOT EXISTS )?${IDENT} \(`),
  new RegExp(String.raw`^CREATE (UNIQUE )?INDEX (CONCURRENTLY )?(IF NOT EXISTS )?(${IDENT} )?ON (ONLY )?${IDENT}`),
  new RegExp(String.raw`^CREATE TYPE ${IDENT} AS ENUM \(`),
  new RegExp(String.raw`^ALTER TYPE ${IDENT} ADD VALUE (IF NOT EXISTS )?''( (BEFORE|AFTER) '')?$`),
  /^(BEGIN|COMMIT|START TRANSACTION)$/,
];
/** One action of `ALTER TABLE <t> a, b, ...`: adding a column or constraint, relaxing NOT NULL, setting a default. */
const ADDITIVE_ALTER_ACTION = [
  /^ADD .+/,
  new RegExp(String.raw`^ALTER (COLUMN )?${IDENT} (DROP NOT NULL|SET DEFAULT .+)$`),
];
const ALTER_TABLE = new RegExp(String.raw`^ALTER TABLE (IF EXISTS )?(ONLY )?${IDENT} (.+)$`);

/**
 * Pure. Normalized statements of a SQL text, or null when it cannot be read for sure. Strings become '' and quoted
 * identifiers "I" so nothing inside them counts; `--` and `/* *\/` comments are dropped.
 */
export function sqlStatements(sql) {
  let out = "", i = 0;
  const s = String(sql ?? "");
  while (i < s.length) {
    const c = s[i], n = s[i + 1];
    if (c === "-" && n === "-") { const e = s.indexOf("\n", i); i = e < 0 ? s.length : e; out += " "; continue; }
    if (c === "/" && n === "*") { const e = s.indexOf("*/", i + 2); if (e < 0) return null; i = e + 2; out += " "; continue; }
    if (c === "$" && /^\$[A-Za-z_0-9]*\$/.test(s.slice(i))) return null; // dollar-quoted body (functions, DO): not read
    if (c === "'") {
      const backslash = /[Ee]$/.test(s.slice(0, i)) && !/[A-Za-z0-9_]$/.test(s.slice(0, i - 1));
      let j = i + 1;
      for (;;) {
        if (j >= s.length) return null;
        if (backslash && s[j] === "\\") { j += 2; continue; }
        if (s[j] === "'") { if (s[j + 1] === "'") { j += 2; continue; } break; }
        j++;
      }
      out += "''"; i = j + 1; continue;
    }
    if (c === '"') {
      let j = i + 1;
      for (;;) {
        if (j >= s.length) return null;
        if (s[j] === '"') { if (s[j + 1] === '"') { j += 2; continue; } break; }
        j++;
      }
      out += '"I"'; i = j + 1; continue;
    }
    out += c; i++;
  }
  return out.split(";").map((t) => t.replace(/\s+/g, " ").trim().toUpperCase()).filter(Boolean);
}

/** Split on commas outside parentheses. */
function topLevelParts(text) {
  const parts = [];
  let depth = 0, cur = "";
  for (const c of text) {
    if (c === "(") depth++;
    else if (c === ")") depth--;
    if (c === "," && depth === 0) { parts.push(cur.trim()); cur = ""; } else cur += c;
  }
  parts.push(cur.trim());
  return parts;
}

/** Pure. True when the normalized statement only adds schema (see ADDITIVE_SQL). */
export function isAdditiveStatement(st) {
  if (ADDITIVE_SQL.some((re) => re.test(st))) return true;
  const m = ALTER_TABLE.exec(st);
  if (!m) return false;
  return topLevelParts(m[3]).every((a) => ADDITIVE_ALTER_ACTION.some((re) => re.test(a)));
}

/** Pure. Reasons (data:...) for the migration files of a PR; [] when none is touched or all are additive. */
export function irreversibleDataChanges(files) {
  const out = [];
  for (const f of files ?? []) {
    const names = [f.filename, f.previous_filename].filter(Boolean);
    const p = names.find((n) => MIGRATION_SQL.test(n));
    if (!p) continue;
    if (f.status !== "added" || (f.previous_filename && f.previous_filename !== f.filename)) { out.push(`data:migration-${f.status ?? "changed"}:${p}`); continue; }
    if (typeof f.patch !== "string") { out.push(`data:migration-unreadable:${p}`); continue; }
    const added = f.patch.split("\n").filter((l) => /^\+/.test(l) && !/^\+\+\+/.test(l)).map((l) => l.slice(1)).join("\n");
    const statements = sqlStatements(added);
    if (!statements) { out.push(`data:migration-unparsed:${p}`); continue; }
    if (!statements.every(isAdditiveStatement)) out.push(`data:non-additive-sql:${p}`);
  }
  return out;
}

/** Read one file at a ref through the contents API: text, or null when absent. Other errors throw. */
async function readAt(ghGetAsync, repo, path, ref) {
  try {
    const c = await ghGetAsync(`repos/${repo}/contents/${path.split("/").map(encodeURIComponent).join("/")}?ref=${ref}`);
    return Buffer.from(String(c.content ?? ""), c.encoding === "base64" ? "base64" : "utf8").toString("utf8");
  } catch (e) {
    if (/HTTP 404|Not Found/i.test(String(e?.stderr ?? e?.message ?? ""))) return null;
    throw e;
  }
}

/**
 * Audit every .github/workflows file the PR touches (workflow-audit.mjs) at the merge base and the head. Returns
 * reasons (empty = every touched workflow is mechanically harmless), or [] when the PR touches no workflow. Any read
 * error is a reason (fail-closed).
 */
export async function loadWorkflowAudit(repo, pr, files, ghGetAsync) {
  const touched = (files ?? []).filter((f) => [f.filename, f.previous_filename].some((p) => p && /^\.github\/workflows\//.test(p)));
  if (!touched.length) return [];
  try {
    const cmp = await ghGetAsync(`repos/${repo}/compare/${pr.base.sha}...${pr.head.sha}`);
    const mergeBase = cmp.merge_base_commit?.sha;
    if (!/^[0-9a-f]{40}$/.test(mergeBase ?? "")) return ["workflow:unreadable:merge-base"];
    const out = [];
    for (const f of touched) {
      const base = f.status === "added" ? null : await readAt(ghGetAsync, repo, f.previous_filename ?? f.filename, mergeBase);
      const head = f.status === "removed" ? null : await readAt(ghGetAsync, repo, f.filename, pr.head.sha);
      out.push(...auditWorkflow(f.filename, base, head, { status: f.status, previous: f.previous_filename }));
    }
    return out;
  } catch {
    return ["workflow:unreadable:api"];
  }
}

const canonical = (v) => (Array.isArray(v) ? `[${v.map(canonical).join(",")}]` : v && typeof v === "object" ? `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canonical(v[k])}`).join(",")}}` : JSON.stringify(v));

/**
 * Pure. Compare the `approvals` array of one task record at the merge base and at the PR head (texts; null = file
 * absent). Any difference at all — one changed field, reordered entries, an added or removed entry — is reported, so a
 * PR cannot edit part of an approval record and still merge without the owner. A new record may only carry entries
 * that grant nothing (state pending / not_needed, no basis). Unparsable JSON counts as a change (fail-closed).
 * @returns {string|null} reason, or null when the approvals are untouched
 */
export function approvalChange(path, baseText, headText) {
  const parse = (t) => { if (t === null || t === undefined) return { absent: true }; try { const j = JSON.parse(t); return { approvals: j?.approvals ?? null }; } catch { return { bad: true }; } };
  const base = parse(baseText), head = parse(headText);
  if (base.bad || head.bad) return `approvals-unreadable:${path}`;
  if (head.absent) return base.absent || !(base.approvals?.length) ? null : `approvals-removed:${path}`;
  if (base.absent) {
    const grants = (head.approvals ?? []).some((a) => !["pending", "not_needed"].includes(a?.state) || (a?.basis !== undefined && a?.basis !== null && a?.basis !== ""));
    return grants ? `approvals-granted:${path}` : null;
  }
  return canonical(base.approvals ?? null) === canonical(head.approvals ?? null) ? null : `approvals-changed:${path}`;
}

/**
 * Read every task record the PR touches at the merge base and at the head (contents API) and compare its approvals.
 * Any read error other than "file absent" is a reason (fail-closed). Returns [] when no task record is touched.
 */
export async function loadApprovalChanges(repo, pr, files, ghGetAsync) {
  const paths = [...new Set((files ?? []).flatMap((f) => [f.filename, f.previous_filename]).filter((p) => p && TASK_RECORD.test(p)))];
  if (!paths.length) return [];
  const read = (path, ref) => readAt(ghGetAsync, repo, path, ref);
  try {
    const cmp = await ghGetAsync(`repos/${repo}/compare/${pr.base.sha}...${pr.head.sha}`);
    const mergeBase = cmp.merge_base_commit?.sha;
    if (!/^[0-9a-f]{40}$/.test(mergeBase ?? "")) return ["approvals-unreadable:merge-base"];
    const out = [];
    for (const p of paths) {
      const r = approvalChange(p, await read(p, mergeBase), await read(p, pr.head.sha));
      if (r) out.push(r);
    }
    return out;
  } catch {
    return ["approvals-unreadable:api"];
  }
}

/**
 * Why a PR needs the owner's merge (empty = it may merge automatically). `approvals` = loadApprovalChanges() result
 * (every GitHub-reading caller passes it). Without it (pure callers) a coarse line check stands in: any +/- line that
 * mentions approvals in a task record, or a task record whose patch is unreadable.
 * `isolation` (MJU_PREVIEW_ISOLATION=on): high stops being a reason by itself; infrastructure paths, an incomplete
 * file list and an empty file list still are (fail-closed).
 * @param {any} readiness
 * @param {{ author?: string | null, files?: any[], approvals?: string[] | null, isolation?: boolean, workflows?: any }} opts
 */
export function ownerMergeReasons(readiness, { author, files, approvals = null, isolation = false, workflows = null }) {
  const reasons = [];
  const names = (files ?? []).flatMap((f) => [f.filename, f.previous_filename].filter(Boolean));
  // A workflow file counts as infrastructure unless the workflow audit (loadWorkflowAudit, read from the base and the
  // head by vercel's code) found nothing that widens it. Without an audit result every workflow stays infrastructure.
  const auditedOk = (p) => WORKFLOW_DIR.test(p) && Array.isArray(workflows) && !workflows.some((w) => String(w).endsWith(`:${p}`) || /:unreadable:/.test(String(w)));
  if (Array.isArray(workflows)) reasons.push(...workflows);
  reasons.push(...irreversibleDataChanges(files));
  const infra = names.filter((p) => INFRA_PATHS.some((re) => re.test(p)) && !auditedOk(p));
  const infraReason = () => `high:infra:${infra[0]}${infra.length > 1 ? `+${infra.length - 1}` : ""}`;
  if (readiness.risk === "high") {
    if (!isolation) reasons.push("high");
    else {
      const partial = !names.length || (readiness.riskReasons ?? []).some((r) => /개만 읽음/.test(String(r)));
      if (partial) reasons.push("high:file-list-incomplete");
      else if (infra.length) reasons.push(infraReason());
    }
  } else if (infra.length) {
    // 2026-12-17 (DECISION-AUTHORITY.md): an infrastructure path is never an ordinary merge, whatever pr-risk says
    // (scripts/dev|context changes were classified medium and needed nothing beyond a medium verification).
    reasons.push(infraReason());
  }
  // Reserved paths outside the lists above (delegation.mjs RESERVED_PATHS: test gate config, DB TLS...): the owner's
  // merge whatever the risk.
  const listed = (p) => [...INFRA_PATHS, ...OWNER_MERGE_PATHS].some((re) => re.test(p));
  reasons.push(...reservedReasons(files).filter((r) => !listed(r.split(":").slice(2).join(":"))));
  // Privacy documents and personal-data fields (owner guideline 10장): never an ordinary merge; with delegation on they
  // clear through the delegated path with the reviewer's attestation, with it off they are the owner's.
  reasons.push(...privacyReviewReasons(files));
  const policy = names.filter((p) => OWNER_MERGE_PATHS.some((re) => re.test(p)));
  if (policy.length) reasons.push(`policy:${policy[0]}${policy.length > 1 ? `+${policy.length - 1}` : ""}`);
  if (!AUTO_AUTHORS.has(author ?? "")) reasons.push(`author:${author ?? "unknown"}`);
  // Task records carry approvals (AGENTS.md): changing them is the owner's to merge.
  if (Array.isArray(approvals)) reasons.push(...approvals);
  else {
    const approval = (files ?? []).find((f) => TASK_RECORD.test(f.filename) && (typeof f.patch !== "string" || f.patch.split("\n").some((l) => /^[+-]/.test(l) && /approv|"basis"/i.test(l))));
    if (approval) reasons.push(`approvals:${approval.filename}`);
  }
  return reasons;
}

/**
 * Pure. `readiness` = merge-readiness.evaluate(...).
 * @param {any} readiness
 * `delegation` (DECISION-AUTHORITY.md): delegation.loadDelegationInput() result when delegation is on (MJU_DELEGATION
 * is not "off"), else null (the pre-2026-12-17 rules: every owner reason is the owner's). With it, owner reasons are
 * split into reserved (still the owner's) and delegable ones; delegable ones clear only with the operations decision,
 * an independent high verification and a security review (evaluateDelegation). Any PR, delegated or not, is held by a
 * standing operations hold or an unresolved disagreement, and goes to the owner when a reviewer or the operations
 * decision names an owner class.
 * @param {{ author?: string | null, files?: any[], approvals?: string[] | null, isolation?: boolean, workflows?: any, delegation?: any }} opts
 */
export function guardDecision(readiness, { author, files, approvals = null, isolation = false, workflows = null, delegation = null }) {
  let owner = ownerMergeReasons(readiness, { author, files, approvals, isolation, workflows });
  let ops = [], delegated = null, judged = null;
  if (delegation) {
    const split = splitOwnerReasons(owner, files, { infra: INFRA_PATHS, policy: OWNER_MERGE_PATHS });
    // Reserved paths count whatever ownerMergeReasons emitted for them (2026-12-17 independent verification B1: with
    // isolation off only `high` was emitted and reserved paths slipped into the delegated path). Dependency changes
    // carry a mechanical floor: registry sources with integrity, no scripts/overrides/source swaps in package.json.
    const deps = owner.some((r) => r.startsWith("high:infra:") || r === "high") || (files ?? []).some((f) => /(^|\/)package(-lock)?\.json$/.test(f.filename ?? ""))
      ? [...manifestIssues(files), ...(delegation.dependencies ?? [])].map((x) => `reserved:boundary:dependency:${x}`) : [];
    const reserved = [...new Set([...split.reserved, ...reservedReasons(files), ...deps])];
    const delegable = reserved.length === 0 && split.delegable.length > 0;
    judged = evaluateDelegation({ records: delegation.records, shas: delegation.shas, implementers: delegation.implementers, delegable, attests: requiredAttests(split.delegable), unattributed: delegation.unattributed ?? 0 });
    if (delegation.commentsComplete === false && delegable) judged.pending.push("ops:comments-unreadable");
    owner = [...(reserved.length ? [...new Set([...owner, ...reserved])] : []), ...judged.escalated];
    // pending reasons hold any PR (disagreement, self-verification); missing records only matter for delegable ones.
    // Once a reviewer or the decision escalated to the owner, the records a delegated merge would need (a passing
    // owner=none security review, the operations decision, attestations) are moot: the owner decides instead. Left in
    // `ops`, they kept the PR out of awaitsOwnerOnly, so the executor never requested the owner's approval
    // (2026-12-22, #157: security owner=privacy, no decision → ops:security-missing,ops:decision-missing, no request).
    // Holds, disputes and self-verification still hold an escalated PR, and so does a missing security review: only an
    // independent review of the CURRENT head (any owner class) makes ops:security-missing moot, so an escalation by an
    // implementer's decision or a review of an older head never skips it (PR 158 verification blocker 1).
    const moot = (p) => MOOT_WHEN_ESCALATED.test(p) || (p === "ops:security-missing" && judged.securityReviewed === true);
    const pending = judged.escalated.length ? judged.pending.filter((p) => !moot(p)) : judged.pending;
    ops = [...judged.hold, ...pending];
    if (delegable && !judged.escalated.length && !ops.length) delegated = { reasons: split.delegable, ...judged.basis };
  }
  const codes = (list) => list.map((x) => x.code).join(",");
  let state, description;
  if (readiness.blockers.length) { state = "failure"; description = `차단: ${codes(readiness.blockers)}`; }
  else if (owner.length) { state = "pending"; description = `소유자 병합 필요: ${owner.join(", ")}${readiness.waiting.length ? ` / 대기: ${codes(readiness.waiting)}` : ""}`; }
  else if (ops.length) { state = "pending"; description = `운영 판단 대기: ${ops.join(", ")}${readiness.waiting.length ? ` / 대기: ${codes(readiness.waiting)}` : ""}`; }
  else if (readiness.waiting.length) { state = "pending"; description = `대기: ${codes(readiness.waiting)}`; }
  else if (delegated) { state = "success"; description = `운영 위임 병합 가능 risk=${readiness.risk} decision=${String(delegated.decision?.session ?? "").slice(-6)}`; }
  else { state = "success"; description = `자동 병합 가능 risk=${readiness.risk}${readiness.verification.record ? ` verified=${readiness.verification.record.sha.slice(0, 7)}` : ""}`; }
  const autoEligible = !readiness.blockers.length && !owner.length && !ops.length && readiness.waiting.every((w) => ENABLE_WAITS.has(w.code));
  const head = ` (head ${String(readiness.head ?? "").slice(0, 7)})`;
  // GitHub keeps 140 characters of a status description: keep the head visible
  const text = description.length + head.length > 140 ? `${description.slice(0, 139 - head.length)}…` : description;
  return { state, description: `${text}${head}`, owner, ops, delegated, autoEligible, delegation: judged ? describeDelegation(judged) : null };
}

/**
 * True only when the owner has applied the permission change: repository auto-merge is allowed AND an active ruleset
 * on `vercel` requires the `merge-guard` status. Until then agents refuse to switch auto-merge on.
 */
export async function automationArmed(repo, ghGetAsync) {
  const [meta, rulesets] = await Promise.all([ghGetAsync(`repos/${repo}`), ghGetAsync(`repos/${repo}/rulesets?includes_parents=false`)]);
  const reasons = [];
  if (meta.allow_auto_merge !== true) reasons.push("저장소 auto-merge 꺼짐");
  let guarded = false;
  for (const r of rulesets ?? []) {
    if (r.enforcement !== "active" || r.target !== "branch") continue;
    const full = await ghGetAsync(`repos/${repo}/rulesets/${r.id}`);
    const targetsVercel = (full.conditions?.ref_name?.include ?? []).some((x) => x === "refs/heads/vercel" || x === "~DEFAULT_BRANCH");
    const checks = (full.rules ?? []).find((x) => x.type === "required_status_checks")?.parameters?.required_status_checks ?? [];
    if (targetsVercel && checks.some((c) => c.context === "merge-guard")) guarded = true;
  }
  if (!guarded) reasons.push("vercel Ruleset에 필수 상태 merge-guard 없음");
  return { armed: reasons.length === 0, reasons };
}

/**
 * The Preview isolation switch. In Actions the workflow passes `vars.MJU_PREVIEW_ISOLATION` as an environment variable
 * (GITHUB_TOKEN cannot read repository variables); an agent's merge-watch reads the variable with its own credential.
 * Any read error means off (fail-closed: the PR then waits for the owner, as before).
 * @param {string} repo @param {(path: string) => Promise<any>} ghGetAsync @param {Record<string, string | undefined>} [env]
 */
export async function readIsolation(repo, ghGetAsync, env = process.env) {
  try {
    const on = env.GITHUB_ACTIONS === "true" ? isolationOn(env.MJU_PREVIEW_ISOLATION) : isolationOn((await ghGetAsync(`repos/${repo}/actions/variables/MJU_PREVIEW_ISOLATION`))?.value);
    if (!on) return false;
    // the variable alone is not enough: without the protected production branch the owner would still deploy
    // vercel, so agent-merged high changes would reach Production the old way (PREVIEW-ISOLATION.md 3장)
    const rules = await ghGetAsync(`repos/${repo}/rules/branches/production`);
    const types = new Set((Array.isArray(rules) ? rules : []).map((r) => r?.type));
    return PRODUCTION_RULES.every((t) => types.has(t));
  } catch { return false; }
}

/**
 * Stalled auto-merge (2026-12-16, PR #77): auto-merge was on, the guard had posted `success` for the head, `verify`
 * was green and GitHub reported the PR `clean` -- and GitHub never merged it (no event, no error on the PR). GitHub
 * re-checks auto-merge when a required status arrives, so the scheduled run re-evaluates exactly these PRs and posts a
 * fresh `merge-guard` status (the same decision code: it can still say pending/failure and switch auto-merge off).
 * Nothing here merges or switches auto-merge on. Candidates: open, not draft, base vercel, auto-merge on, and quiet for
 * `minMinutes` (a PR that just changed is still being handled by the event-driven runs). Pure.
 * @param {any[]} prs  `GET pulls?state=open` items @param {number} now @param {number} [minMinutes]
 */
export function stalledAutoMerge(prs, now, minMinutes = 20) {
  return (prs ?? [])
    .filter((p) => p?.state === "open" && !p.draft && p.base?.ref === "vercel" && p.auto_merge != null)
    .filter((p) => (now - Date.parse(p.updated_at ?? "")) / 60000 >= minMinutes)
    .map((p) => p.number);
}

/**
 * Dependent PRs (2026-12-16, PR #105): a PR whose body names `Depends-on: #N` stays `pending` (dependency-open) until
 * something re-judges it after #N merges. The merge executor merges with its App token, not through GitHub auto-merge,
 * so such a PR has auto-merge off and stalledAutoMerge never picked it: #105 waited 35 minutes after #104 merged until
 * a person posted a comment. Re-judged on every push CI of `vercel` (a merge landed: --dependents) and, as a fallback,
 * by the scheduled run when quiet for `minMinutes`. The same decision code runs, so a PR whose prerequisite is still
 * open stays pending. Pure.
 * @param {any[]} prs  `GET pulls?state=open` items @param {number | null} [now] @param {number} [minMinutes]
 */
export function dependentPrs(prs, now = null, minMinutes = 20) {
  return (prs ?? [])
    .filter((p) => p?.state === "open" && !p.draft && p.base?.ref === "vercel" && dependsOn(p.body, p.number).length > 0)
    .filter((p) => now === null || (now - Date.parse(p.updated_at ?? "")) / 60000 >= minMinutes)
    .map((p) => p.number);
}

/**
 * Pure. The newest `merge-guard` status in a commit's status list (GitHub returns newest first) already says this.
 * Dependent PRs are re-judged on every vercel push and every 30 minutes; re-posting an unchanged status would spend
 * GitHub's limit of 1,000 statuses per commit and context.
 */
export function sameGuardStatus(statuses, d, context = "merge-guard") {
  const cur = (statuses ?? []).find((s) => s?.context === context);
  // only this workflow's own status counts: anyone else's newest merge-guard status is overwritten
  return Boolean(cur) && cur.creator?.login === "github-actions[bot]" && cur.state === d.state && cur.description === d.description;
}

export async function guardOne(repo, n, { apply, loadPr, ghGetAsync, write, retryDelayMs = 4000, isolation = false, skipUnchanged = false, delegationEnabled = false }) {
  let loaded = await loadPr(repo, n);
  // GitHub computes mergeability lazily: a first read often says null. Re-read a few times (bounded, inside Actions)
  // so the status does not stay pending only because nobody asked again.
  for (let i = 0; i < 3 && loaded.pr.state === "open" && (loaded.pr.mergeable === null || loaded.pr.mergeable === undefined); i += 1) {
    await new Promise((r) => setTimeout(r, retryDelayMs));
    loaded = await loadPr(repo, n);
  }
  const { pr, files } = loaded;
  if (pr.state !== "open") return `#${n}: closed, skipped`;
  if (pr.head?.repo?.full_name !== repo) return `#${n}: fork PR, no status written (required check stays missing: owner merge)`;
  const r = evaluate(loaded);
  const approvals = await loadApprovalChanges(repo, pr, files, ghGetAsync);
  const workflows = await loadWorkflowAudit(repo, pr, files, ghGetAsync);
  const delegation = delegationEnabled ? await loadDelegationInput(repo, loaded, ghGetAsync) : null;
  const d = guardDecision(r, { author: pr.user?.login, files, approvals, isolation, workflows, delegation });
  const disable = pr.auto_merge != null && !d.autoEligible;
  // the step summary is the decision log of this run: every record the decision rested on (DECISION-AUTHORITY.md 6장)
  const line = `#${n} ${d.state}: ${d.description}${disable ? " → auto-merge off" : ""}${d.delegation ? ` | ${d.delegation}` : ""}`;
  if (!apply) return `${line} (dry run)`;
  // an unreadable status list means "post it" (fail toward a fresh status, never toward silence)
  const statuses = skipUnchanged && !disable ? await ghGetAsync(`repos/${repo}/commits/${pr.head.sha}/statuses?per_page=100`).catch(() => null) : null;
  // MJU_GUARD_SOURCE=app (HARDENING.md): this GITHUB_TOKEN decision is `merge-guard/decision`; the required
  // `merge-guard` comes from the auto-merge App (merge-executor.mjs), which re-makes the decision with the same code
  const context = typeof write.decisionContext === "function" ? write.decisionContext() : "merge-guard";
  if (statuses && sameGuardStatus(statuses, d, context)) {
    return `${line} (unchanged, not re-posted)`;
  }
  write.postGuardStatus(repo, pr.head.sha, { state: d.state, description: d.description, targetUrl: process.env.RUN_URL || null, context });
  if (disable) write.disableAutoMerge(repo, pr.node_id);
  return line;
}

if (process.argv[1] && import.meta.filename === process.argv[1]) {
  const { loadPr, ghGetAsync, repoFromArgs } = await import("./github-read.mjs");
  const write = await import("./github-write.mjs");
  const args = process.argv.slice(2);
  const repo = repoFromArgs(args);
  const val = (k) => (args.includes(k) ? args[args.indexOf(k) + 1] : null);
  const switchOn = process.env.MJU_MERGE_GUARD === "on";
  const apply = args.includes("--apply") && switchOn;
  let numbers = [];
  // dependent PRs only get a status when it changed; stalled auto-merge PRs are re-posted on purpose (GitHub re-checks)
  let quiet = new Set();
  if (val("--pr")) numbers = [Number(val("--pr"))];
  else if (args.includes("--stalled")) {
    // scheduled re-check of PRs whose auto-merge GitHub left hanging (stalledAutoMerge)
    const open = await ghGetAsync(`repos/${repo}/pulls?state=open&base=vercel&per_page=100`);
    const stalled = stalledAutoMerge(open, Date.now());
    quiet = new Set(dependentPrs(open, Date.now()).filter((n) => !stalled.includes(n)));
    numbers = [...new Set([...stalled, ...quiet])];
  } else if (args.includes("--dependents")) {
    // a commit landed on vercel (a PR merged): re-judge every open PR that names a prerequisite (dependentPrs)
    numbers = dependentPrs(await ghGetAsync(`repos/${repo}/pulls?state=open&base=vercel&per_page=100`));
    quiet = new Set(numbers);
  } else if (/^[0-9a-f]{40}$/.test(val("--sha") ?? "")) {
    const sha = val("--sha");
    const prs = await ghGetAsync(`repos/${repo}/commits/${sha}/pulls`);
    numbers = (prs ?? []).filter((p) => p.state === "open" && p.head?.sha === sha && p.base?.ref === "vercel").map((p) => p.number);
  } else { console.error("usage: merge-guard.mjs --pr <n> | --sha <40-hex> | --stalled | --dependents [--apply] [--repo owner/name]"); process.exit(2); }
  if (!numbers.every((x) => Number.isInteger(x) && x > 0)) { console.error("bad PR number"); process.exit(2); }
  const lines = [];
  const isolation = await readIsolation(repo, ghGetAsync);
  if (isolation) lines.push("Preview isolation on: high application changes may merge with a current high verification (PREVIEW-ISOLATION.md 4장)");
  // kill switch: repository variable MJU_DELEGATION=off restores the pre-delegation rules (DECISION-AUTHORITY.md 7장)
  const delegationEnabled = delegationOn(process.env.MJU_DELEGATION);
  if (!delegationEnabled) lines.push("delegation off (MJU_DELEGATION=off): every owner reason is the owner's merge");
  for (const n of numbers) lines.push(await guardOne(repo, n, { apply, loadPr, ghGetAsync, write, isolation, skipUnchanged: quiet.has(n), delegationEnabled }));
  if (!numbers.length) {
    lines.push(args.includes("--stalled") ? "no stalled auto-merge PR" : args.includes("--dependents") ? "no open PR names a prerequisite" : "no open PR for this commit");
  }
  if (args.includes("--apply") && !switchOn) lines.push("dry run: repository variable MJU_MERGE_GUARD is not 'on' (permission change not applied)");
  console.log(lines.join("\n"));
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, ["### merge-guard", "", ...lines.map((l) => `- ${l}`), ""].join("\n"));
}
