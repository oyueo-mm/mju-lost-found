#!/usr/bin/env node
/**
 * Technical decision delegation (docs/operations/DECISION-AUTHORITY.md, 2026-12-17 owner policy).
 *
 * The integrated operations model (총괄, Opus Medium) decides technical risk, harness improvements, permission policy
 * reviews and merges. The owner decides only what is reserved below: the delegation and its gates themselves (the
 * security boundary), irreversible data changes, real cost, personal-data collection and Production.
 *
 * This file is the constitution's machine half. It lives in scripts/ci/ (reserved: only the owner merges changes to
 * it), and merge-guard/merge-executor always run vercel's copy, so a PR cannot widen what it decides about itself.
 *
 * A PR whose ONLY owner-merge reasons are delegable (merge-guard ownerMergeReasons: `high` without isolation,
 * `high:infra:` on non-reserved paths, `policy:` on non-reserved documents, `privacy-review:` on privacy documents and
 * personal-data fields, the last with the reviewer's attestation) merges without the owner when, at the
 * current head (or a head whose PR diff is proven identical, github-read.inheritedRecord):
 *   1. MJU-FIND-VERIFY  risk=high result=pass blockers=0 session=<V>      independent deep verification
 *   2. MJU-FIND-SECURITY result=pass blockers=0 owner=none session=<S>    security review (no reserved class found)
 *   3. MJU-FIND-DECISION decision=merge owner=none model=<opus…> session=<D>, posted AFTER 1 and 2   operations decision
 *   D ∉ implementers (Claude-Session trailers of the PR's commits), V ∉ implementers, S ∉ implementers, V ≠ D, S ≠ D.
 * Disagreement (any session whose newest record of a kind is not a pass) blocks until that session posts a pass again
 * or two further sessions, independent of the implementers, the decider and the dissenter, pass after the dissent
 * (tie-break). Otherwise the PR stays on hold. A record naming an owner class (owner=data|cost|privacy|boundary|production)
 * or decision=owner sends the PR to the owner; decision=hold holds any PR, delegated or not.
 *
 * Records are OWNER-account PR comments (every agent session comments as the owner); an edited record never passes.
 * The session ids are what makes "another session judged it" checkable: a record without one does not count here.
 *
 * Library only (merge-guard, merge-executor and merge-watch import it). The command line is scripts/ci/decision.mjs
 * (brief, format, ledger).
 */
import { parseVerification } from "./verification.mjs";

/** Owner classes a record may name; any of them sends the PR to the owner. */
export const OWNER_CLASSES = ["boundary", "data", "cost", "privacy", "production"];

/**
 * Paths only the owner may merge, whatever the records say. [pattern, class, why]. Changing this list is itself a
 * change to scripts/ci/ (reserved).
 */
/** Marks reserved entries that only existed because session-run code held the owner's credentials (see below). */
export const SANDBOX_LIFTED = "sandbox-lifted";
/** The session sandbox is in force (repository variable set by the owner's hardening setup after the Setup script). */
export const sessionSandboxOn = (env = process.env) => env.MJU_SESSION_SANDBOX === "on";
export const RESERVED_PATHS = [
  [/^scripts\/ci\//, "boundary", "판정·병합·검증 게이트(scripts/ci)"],
  // Code agent sessions run routinely (heartbeat ops-brief, decision brief, gh helpers, type generation and build) runs
  // with the session's GitHub credentials, which the cloud proxy attaches to every request whatever the environment
  // (measured 2026-12-17: an unauthenticated request reached api.github.com as the owner). Stripping tokens cannot help,
  // so this code stays the owner's merge (2026-12-17 third re-verification). Tests are judged by pr-risk SESSION_EXEC.
  // With the session sandbox in force (MJU_SESSION_SANDBOX=on, HARDENING.md: every cloud session command runs offline,
  // only the pinned broker reaches GitHub under the guard's allow rules) the cloud no longer hands this code credentials,
  // so the entries marked SANDBOX_LIFTED are delegable again. The owner's PC is not sandboxed (2026-12-17 final
  // verification B2): whatever the PC runs without a prompt — the guard's AUTO_RUN_SCRIPTS with their imports, and
  // next.config.ts (session-start hook typegen, verify.sh build) — stays reserved whatever the switch says. Only the
  // remaining session tools (scripts/context|dev outside the auto-run list, e.g. ops-brief) are lifted: on the PC they
  // run after a prompt. Until the owner's setup switches it on they stay reserved too.
  [/^scripts\/(context|dev)\//, "boundary", "세션이 일상적으로 실행하는 운영 도구(세션 자격 증명)", SANDBOX_LIFTED],
  [/^next\.config\.ts$/, "boundary", "세션 시작 훅·verify.sh 빌드가 확인 없이 실행하는 설정(소유자 PC는 격리 없음)"],
  // The cloud Setup script (runs as root; the owner approves a commit and a hash, not the content) and the PC installer
  [/^scripts\/cloud\/([^/]+\.sh|windows\/)/, "boundary", "Setup script·PC 설치본(소유자가 내용 검토 없이 커밋 단위 승인)"],
  // Code that runs with the owner's credentials without anyone being asked (2026-12-17 re-verification blocker 2): the
  // managed harness (guard, executor, session start, settings) and every repository script the guard runs without a
  // prompt, with their local imports. scripts/ci/boundary.test.ts checks this list against the guard's AUTO_RUN_SCRIPTS
  // and their imports, so a guard change that auto-runs a new script fails CI until the owner reserves it here.
  [/^scripts\/cloud\/managed\//, "boundary", "권한 가드·실행기·세션 시작(확인 없이 실행)"],
  // Not lifted by the session sandbox: the same guard runs these without a prompt on the owner's PC (no sandbox there).
  [/^scripts\/cloud\/(bootstrap\.mjs|build-env-setup\.mjs|permissions\/(harness|prompt-count)\.mjs)$/, "boundary", "가드가 확인 없이 실행하는 스크립트(PC 포함)"],
  [/^scripts\/(dev\/gh-get|context\/(task-state|token-usage))\.mjs$/, "boundary", "가드가 확인 없이 실행하는 스크립트(PC 포함)"],
  // .github outside workflows: CODEOWNERS and the owner's setup tools. dependabot.yml (update cadence) is delegable.
  [/^\.github\/(?!(workflows\/|dependabot\.ya?ml$))/, "boundary", ".github 설정·소유자 설정 도구"],
  [/^\.claude\//, "boundary", "에이전트 권한 경계(.claude)"],
  // the managed settings' deny/ask lists and autoMode rules are what block an action when the guard has no decision
  // (2026-12-17 independent verification B2). The guard itself stays delegable: boundary.test.ts pins it to deny/ask.
  [/^scripts\/cloud\/managed\/managed-settings\.json$/, "boundary", "관리 설정(deny·ask·autoMode 경계)"],
  [/^(AGENTS|CLAUDE)\.md$/, "boundary", "에이전트 최상위 지침·승인 정책"],
  [/^docs\/operations\/(DECISION-AUTHORITY|AUTO-MERGE|DELIVERY-POLICY|PREVIEW-ISOLATION)\.md$/, "boundary", "위임·병합·검증 정책 문서"],
  [/^vitest\.config\.[cm]?[jt]s$/, "boundary", "테스트 게이트 범위(vitest 설정)"],
  [/^src\/lib\/db\/(accessPolicy\.mjs|tls\.ts)$/, "boundary", "DB 권한·TLS"],
  [/^prisma7?\.config\.ts$/, "boundary", "DB 설정(마이그레이션 단계가 실행)"],
  [/^certs\//, "boundary", "DB 인증서(CA)"],
  [/(^|\/)\.env/, "boundary", "환경 변수 파일"],
  [/(^|\/)node_modules(\/|$)/, "boundary", "패키지 해석 경로"],
  [/^(\.vercelignore|\.npmrc)$/, "boundary", "배포 업로드 범위·패키지 설치 설정"],
  [/^docs\/CI_CD\.md$/, "production", "배포 절차 문서"],
  [/^scripts\/deployments\//, "production", "배포 도구(Production 배포·롤백 포함)"],
  [/^src\/lib\/devstats\/vercelDeployment\.mjs$/, "production", "배포 도구가 토큰과 함께 실행하는 코드"],
  [/^scripts\/(db|backup)\//, "data", "DB·백업 도구"],
  // 2026-12-23: the guard runs these without a prompt (post-deploy read-only checks) or through `mju-run prod-status`
  // (release-stage5 status with the owner's Production credentials, after checking the files equal production/vercel).
  [/^scripts\/operations\/(release-stage5(-policy)?|post-deploy-watch)\.mjs$/, "production", "운영 자격 증명·배포 뒤 점검 스크립트(확인 없이 실행)"],
  [/^scripts\/regression\/security-headers-hosted\.mjs$/, "production", "배포 뒤 보안 헤더 점검(확인 없이 실행)"],
  [/^vercel\.(json|ts|mts|js|mjs|cjs|toml)$/, "cost", "Vercel 설정(크론·함수·지역)"],
];

/**
 * Privacy documents and personal-data fields (owner guideline 10장, 2026-12-17): routine revisions are delegated, only
 * a substantive expansion (new purpose, new third-party provision, collection beyond the stated items, a major change
 * to user rights, unresolved legal doubt) is the owner's. So these are not reserved: they are `privacy-review:` reasons
 * that clear only through the delegated path (independent high verification + security review + operations decision),
 * and the security review must attest what the harness cannot judge (PRIVACY_ATTESTS). A reviewer who finds a
 * substantive expansion posts owner=privacy and the PR goes to the owner.
 */
export const PRIVACY_REVIEW_PATHS = /** @type {RegExp[]} */ ([
  /^src\/app\/\(policy\)\//,
  /^src\/app\/\(auth\)\/privacy-consent\/consentText\.ts$/,
]);
const POLICY_PAGES = /^src\/app\/\(policy\)\//;
/** Tokens the security record's scope must carry for privacy-review reasons. */
export const PRIVACY_ATTESTS = { routine: "privacy=routine", covered: "privacy-policy=covered" };

/** Pure. [class, why] when a path is reserved, else null. */
export function reservedPath(p, env = process.env) {
  const lifted = sessionSandboxOn(env);
  const hit = RESERVED_PATHS.find(([re, , , flag]) => re.test(String(p ?? "")) && !(lifted && flag === SANDBOX_LIFTED));
  return hit ? [hit[1], hit[2]] : null;
}

/**
 * New personal-data fields: added schema or migration lines that name a personal attribute. A mechanical backstop under
 * the security review, which judges collection in application code.
 */
const PII_WORDS = new Set(["email", "phone", "mobile", "birth", "birthday", "birthdate", "address", "ip", "passport", "resident", "ssn"]);
const PII_PAIRS = new Set(["student id", "student no", "student number", "real name", "device id", "user agent", "e mail"]);
const SCHEMA_FILE = /^prisma\/(schema\.prisma|migrations\/.+\.sql)$/;

/** Pure. True when an identifier-bearing line names a personal attribute (camelCase and snake_case split into words). */
export function namesPersonalData(line) {
  const words = String(line ?? "").replace(/([a-z0-9])([A-Z])/g, "$1 $2").split(/[^A-Za-z0-9]+/).filter(Boolean).map((w) => w.toLowerCase());
  return words.some((w, i) => PII_WORDS.has(w) || PII_PAIRS.has(`${w} ${words[i + 1]}`));
}

/** Pure. Reserved-path reasons for a PR's files (renames count by both names): `reserved:<class>:<path>`. */
export function reservedReasons(files) {
  const out = [];
  for (const f of files ?? []) {
    for (const n of [f.filename, f.previous_filename].filter(Boolean)) {
      const r = reservedPath(n);
      if (r) out.push(`reserved:${r[0]}:${n}`);
    }
  }
  return [...new Set(out)];
}

/**
 * Pure. Privacy review reasons (delegable, see PRIVACY_REVIEW_PATHS): `privacy-review:<path>` for the policy pages and
 * the consent text, `privacy-review:field:<file>` for added personal-data lines, `privacy-review:unreadable:<file>` when
 * a schema patch cannot be read. A new field must already be covered by the CURRENT policy (the reviewer attests
 * privacy-policy=covered). A new field together with a policy page change is the typical collection expansion
 * (guideline 10장, re-verification 2026-12-17 blocker 1): `reserved:privacy:field+policy:<file>`, the owner's whatever
 * the records say. Wording-only policy revisions (no field) stay delegated.
 */
export function privacyReviewReasons(files) {
  const out = [];
  let fields = false, policyChanged = false;
  for (const f of files ?? []) {
    for (const n of [f.filename, f.previous_filename].filter(Boolean)) {
      if (PRIVACY_REVIEW_PATHS.some((re) => re.test(n))) out.push(`privacy-review:${n}`);
      if (POLICY_PAGES.test(n)) policyChanged = true;
    }
    if (SCHEMA_FILE.test(f.filename ?? "")) {
      if (typeof f.patch !== "string") { out.push(`privacy-review:unreadable:${f.filename}`); fields = true; }
      else if (f.patch.split("\n").some((l) => /^\+(?!\+\+)/.test(l) && !/^\+\s*(--|\/\/)/.test(l) && namesPersonalData(l.slice(1)))) {
        out.push(`privacy-review:field:${f.filename}`); fields = true;
      }
    }
  }
  if (fields && policyChanged) for (const r of out.filter((x) => /^privacy-review:(field|unreadable):/.test(x))) out.push(`reserved:privacy:field+policy:${r.split(":").slice(2).join(":")}`);
  return [...new Set(out)];
}

/** Pure. Tokens the security review must attest for these delegable reasons. */
export function requiredAttests(delegable) {
  const list = delegable ?? [];
  const out = [];
  if (list.some((r) => r.startsWith("privacy-review:"))) out.push(PRIVACY_ATTESTS.routine);
  if (list.some((r) => /^privacy-review:(field|unreadable):/.test(r))) out.push(PRIVACY_ATTESTS.covered);
  return out;
}

// ── dependencies (delegated with the three records, plus a mechanical floor) ─────────────────────────────────────
const REGISTRY = "https://registry.npmjs.org/";
const DEP_SECTIONS = new Set(["dependencies", "devDependencies", "optionalDependencies", "peerDependencies"]);
const RANGE = /^(\*|latest|[\^~]?(>=?|<=?|=)?\s*v?\d[\w.+-]*(\s*(\|\||-|\s)\s*[\^~]?(>=?|<=?|=)?\s*v?\d[\w.+-]*)*)$/;

/** Pure. Problems in a package-lock.json text: a source other than the npm registry, a missing integrity hash. */
export function lockfileIssues(text) {
  let j;
  try { j = JSON.parse(text); } catch { return ["lockfile-unparsable"]; }
  const out = [];
  for (const [k, v] of Object.entries(j?.packages ?? {})) {
    if (!k || v?.link || v?.inBundle) continue;
    if (typeof v?.resolved !== "string" || !v.resolved.startsWith(REGISTRY)) out.push(`lockfile-source:${k}`);
    else if (!/^sha(512|384|256|1)-/.test(String(v?.integrity ?? ""))) out.push(`lockfile-integrity:${k}`);
    if (out.length >= 5) break;
  }
  return out;
}

/**
 * Pure. package.json changes beyond dependency versions: lifecycle and other scripts, overrides, a package source that
 * is not a registry range (npm:, git, file:, URL, GitHub shorthand). Those run code at `npm ci` or swap the toolchain,
 * so they stay the owner's (boundary).
 */
export function manifestIssues(files) {
  const out = [];
  for (const f of files ?? []) {
    if (!/(^|\/)package\.json$/.test(f.filename ?? "")) continue;
    if (typeof f.patch !== "string") { out.push(`manifest-unreadable:${f.filename}`); continue; }
    // allowScripts ("<package>@<version>": true — which packages may run install scripts): a version bump of a package
    // already allowed is routine; allowing a new package (or a changed value) is not.
    const allow = (sign) => f.patch.split("\n").filter((l) => l.startsWith(sign)).map((l) => /^"((?:@[^/"]+\/)?[^@"]+)@[^"]+"\s*:\s*(true|false),?$/.exec(l.slice(1).trim())).filter(Boolean);
    const removedAllow = new Set(allow("-").map((m) => `${m[1]}=${m[2]}`));
    for (const m of allow("+")) if (!removedAllow.has(`${m[1]}=${m[2]}`)) out.push(`manifest-allow-scripts:${m[1]}`);
    for (const l of f.patch.split("\n")) {
      if (!/^[+-](?![+-]{2})/.test(l)) continue;
      const line = l.slice(1).trim();
      if (!line || /^[{}\],]+,?$/.test(line)) continue;
      if (/^"((?:@[^/"]+\/)?[^@"]+)@[^"]+"\s*:\s*(true|false),?$/.test(line)) continue; // allowScripts, judged above
      const obj = /^"([^"]+)"\s*:\s*\{\s*$/.exec(line);
      if (obj) { if (!DEP_SECTIONS.has(obj[1])) out.push(`manifest-section:${obj[1]}`); continue; }
      const kv = /^"([^"]+)"\s*:\s*"([^"]*)",?$/.exec(line);
      if (kv && ["version", "description"].includes(kv[1])) continue;
      if (kv && RANGE.test(kv[2].trim())) continue;
      out.push(`manifest-change:${kv ? kv[1] : (/^"([^"]+)"/.exec(line)?.[1] ?? line.slice(0, 40))}`);
    }
  }
  return [...new Set(out)].slice(0, 5);
}

/**
 * Pure. Split merge-guard owner reasons into reserved (owner) and delegable (operations decision). `infra` and `policy`
 * are merge-guard's INFRA_PATHS and OWNER_MERGE_PATHS (passed in, so this module never imports merge-guard).
 * Unknown reasons, and `high` (isolation off or unreadable), are reserved (fail-closed).
 * @param {string[]} reasons @param {any[]} files @param {{ infra?: RegExp[], policy?: RegExp[] }} [lists]
 */
export function splitOwnerReasons(reasons, files, { infra = [], policy = [] } = {}) {
  const reserved = [], delegable = [];
  const names = (files ?? []).flatMap((f) => [f.filename, f.previous_filename].filter(Boolean));
  const perPath = (list, tag) => {
    for (const n of names.filter((p) => list.some((re) => re.test(p)))) {
      const r = reservedPath(n);
      if (r) reserved.push(`reserved:${r[0]}:${n}`); else delegable.push(`${tag}:${n}`);
    }
  };
  for (const r of reasons ?? []) {
    // `high` alone means Preview isolation is off or unreadable: the pre-delegation rule (owner) stands, fail-closed
    // (2026-12-17 independent verification B1). With isolation on, merge-guard names the infra paths instead.
    if (r.startsWith("privacy-review:")) delegable.push(r);
    else if (r.startsWith("high:infra:")) perPath(infra, "infra");
    else if (r.startsWith("policy:")) perPath(policy, "policy");
    else reserved.push(r);
  }
  return { reserved: [...new Set(reserved)], delegable: [...new Set(delegable)] };
}

// ── records ──────────────────────────────────────────────────────────────────────────────────────────────────────
const SESSION = /^session_[A-Za-z0-9]{8,64}$/;
const SHA = /^[0-9a-f]{40}$/;
const OWNER_VALUE = new RegExp(`^(none|(${OWNER_CLASSES.join("|")})(,(${OWNER_CLASSES.join("|")}))*)$`);

/** Pure. `KEY=value ... <tail>=free text` after the marker; null when malformed. */
function parseLine(marker, tail, body) {
  const m = new RegExp(`^${marker}[ \\t]+(.+)$`, "m").exec(String(body ?? ""));
  if (!m) return null;
  const rest = m[1].trim();
  const at = rest.search(new RegExp(`(^|\\s)${tail}=`));
  const head = (at < 0 ? rest : rest.slice(0, at)).trim();
  const text = at < 0 ? "" : rest.slice(at).trim().slice(tail.length + 1).trim();
  const tokens = head ? head.split(/\s+/) : [];
  if (!tokens.every((t) => /^[a-z_]+=\S+$/.test(t))) return null;
  return { kv: Object.fromEntries(tokens.map((p) => p.split(/=(.*)/s).slice(0, 2))), text };
}

/** Pure. MJU-FIND-DECISION sha= decision=merge|hold|owner owner=none|<classes> model= session= basis=<text> */
export function parseDecision(body) {
  const p = parseLine("MJU-FIND-DECISION", "basis", body);
  if (!p) return null;
  const { kv } = p;
  if (!SHA.test(kv.sha ?? "") || !["merge", "hold", "owner"].includes(kv.decision) || !OWNER_VALUE.test(kv.owner ?? "") || !SESSION.test(kv.session ?? "") || !kv.model) return null;
  return { kind: "decision", sha: kv.sha, decision: kv.decision, owner: kv.owner, model: kv.model, session: kv.session, basis: p.text };
}

/** Pure. MJU-FIND-SECURITY sha= result= blockers= owner= session= scope=<text> */
export function parseSecurity(body) {
  const p = parseLine("MJU-FIND-SECURITY", "scope", body);
  if (!p) return null;
  const { kv } = p;
  if (!SHA.test(kv.sha ?? "") || !kv.result || !/^\d+$/.test(kv.blockers ?? "") || !OWNER_VALUE.test(kv.owner ?? "") || !SESSION.test(kv.session ?? "")) return null;
  return { kind: "security", sha: kv.sha, result: kv.result, blockers: Number(kv.blockers), owner: kv.owner, session: kv.session, scope: p.text };
}

/** Pure. MJU-FIND-VERIFY with its optional session= token (verification.mjs ignores it; delegation needs it). */
export function parseVerifyRecord(body) {
  const v = parseVerification(body);
  if (!v) return null;
  const line = /^MJU-FIND-VERIFY[ \t]+(.+)$/m.exec(String(body ?? ""))[1];
  const head = line.split(/(^|\s)scope=/)[0];
  const session = /(?:^|\s)session=(\S+)/.exec(head)?.[1] ?? null;
  return { kind: "verify", ...v, session: session && SESSION.test(session) ? session : null };
}

export function formatDecision({ sha, decision, owner = "none", model, session, basis }) {
  const line = `MJU-FIND-DECISION sha=${sha} decision=${decision} owner=${owner} model=${model} session=${session} basis=${String(basis ?? "").replace(/\s+/g, " ").trim()}`;
  if (!parseDecision(line)) throw new Error("invalid decision: sha 40 hex, decision merge|hold|owner, owner none|" + OWNER_CLASSES.join("|") + ", model, session session_…");
  return line;
}

export function formatSecurity({ sha, result = "pass", blockers = 0, owner = "none", session, scope }) {
  const line = `MJU-FIND-SECURITY sha=${sha} result=${result} blockers=${blockers} owner=${owner} session=${session} scope=${String(scope ?? "").replace(/\s+/g, " ").trim()}`;
  if (!parseSecurity(line)) throw new Error("invalid security record: sha 40 hex, blockers number, owner none|classes, session session_…");
  return line;
}

/** Pure. Every OWNER record of the three kinds in the comments, newest first; edited ones fail. */
export function collectRecords(comments) {
  const out = [];
  for (const c of comments ?? []) {
    if (c.author_association !== "OWNER") continue;
    const edited = Boolean(c.updated_at && c.created_at && c.updated_at !== c.created_at);
    for (const [marker, parse] of [["MJU-FIND-VERIFY", parseVerifyRecord], ["MJU-FIND-SECURITY", parseSecurity], ["MJU-FIND-DECISION", parseDecision]]) {
      const r = parse(c.body);
      const meta = { edited, at: c.created_at, url: c.html_url ?? null, id: c.id ?? null };
      if (r) out.push({ ...r, ...meta });
      // a record line that does not parse (missing session, bad owner class...) may be a dissent: never ignore it silently
      else if (new RegExp(`^${marker}\\b`, "m").test(String(c.body ?? ""))) out.push({ kind: "malformed", marker, sha: /\bsha=([0-9a-f]{40})\b/.exec(String(c.body))?.[1] ?? null, ...meta });
    }
  }
  return out.sort((a, b) => String(b.at).localeCompare(String(a.at)));
}

/** Pure. Claude-Session ids named in commit messages (the implementing sessions). */
export function implementerSessions(commits) {
  const out = new Set();
  for (const c of commits ?? []) for (const m of String(c?.commit?.message ?? "").matchAll(/claude\.ai\/code\/(session_[A-Za-z0-9]{8,64})/g)) out.add(m[1]);
  return out;
}

/**
 * Pure. Non-merge commits without a Claude-Session trailer: their author is unknown, so "not an implementer" cannot be
 * checked (2026-12-17 independent verification, recommendation 1).
 */
export function unattributedCommits(commits) {
  return (commits ?? []).filter((c) => (c?.parents?.length ?? 1) < 2 && !/claude\.ai\/code\/session_[A-Za-z0-9]{8,64}/.test(String(c?.commit?.message ?? ""))).length;
}

/** Pure. A record that qualifies toward a delegated merge (verify must be risk=high; edited records never). */
export const recordPasses = (r) => passes(r);
const passes = (r) => !r.edited && (r.kind === "decision" ? r.decision === "merge" && r.owner === "none"
  : r.result === "pass" && r.blockers === 0 && (r.kind !== "security" || r.owner === "none") && (r.kind !== "verify" || r.risk === "high"));
/** A verify/security record that does not disagree (a medium-risk pass is not a dissent; it just does not qualify). */
const clean = (r) => !r.edited && r.result === "pass" && r.blockers === 0;
const escalation = (r) => !r.edited && ((r.kind === "decision" && r.decision === "owner") || ((r.kind === "decision" || r.kind === "security") && r.owner !== "none"));

/**
 * Pure. Judge the records for one PR head.
 * @param {{ records: any[], shas: string[], implementers: Set<string>|null, delegable: boolean }} input
 *   shas: the current head and, when github-read proved the PR diff identical, the inherited head.
 *   implementers: null when the commit list could not be read completely.
 * @returns {{ ok: boolean, escalated: string[], hold: string[], pending: string[], basis: any }}
 *   escalated → owner merge; hold → operations hold (any PR); pending → what a delegated PR still needs.
 */
export function evaluateDelegation({ records, shas, implementers, delegable, attests = [], unattributed = 0 }) {
  const all = [...(records ?? [])].sort((a, b) => String(b.at).localeCompare(String(a.at)));
  const here = all.filter((r) => shas.includes(r.sha));
  const pending = [];
  // newest record per (kind, session). Decision and security records always carry a session (parsers require it);
  // a verify record without one counts for readiness (merge-readiness) but never here.
  const newestOf = (list) => {
    const m = new Map();
    for (const r of list) if (r.session && r.kind !== "malformed" && !m.has(`${r.kind}|${r.session}`)) m.set(`${r.kind}|${r.session}`, r);
    return [...m.values()];
  };
  const live = newestOf(here);
  // an escalation or a hold stands, across pushes, until the SAME session posts a newer record of that kind without it
  // (2026-12-17 independent verification, recommendation 4: a push must not erase owner=privacy or decision=hold)
  const standing = newestOf(all);
  const escalated = [...new Set(standing.filter(escalation).map((r) => `escalated:${r.kind}:${r.owner !== "none" ? r.owner : "owner"}`))];
  // a hold stands until the same session decides again, or two further independent sessions (not implementers, not
  // the holder) decide merge after it: a hold must not outlive a finished session forever (re-verification note 2)
  const impl0 = implementers ?? new Set();
  const released = (h) => new Set(all.filter((x) => x.kind === "decision" && passes(x) && x.at > h.at && x.session && x.session !== h.session && !impl0.has(x.session)).map((x) => x.session)).size >= 2;
  const hold = standing.filter((r) => r.kind === "decision" && r.decision === "hold" && !r.edited && !released(r)).map((r) => `ops:hold:${r.session}`);

  const impl = implementers ?? new Set();
  const independent = (s) => s && !impl.has(s);
  const deciders = live.filter((r) => r.kind === "decision" && passes(r) && independent(r.session));
  const decision = deciders.find((r) => /opus/i.test(r.model)) ?? null;
  const D = decision?.session ?? null;

  // disagreement: a session whose newest verify/security record does not pass
  const disputes = [];
  for (const kind of ["verify", "security"]) {
    for (const r of live.filter((x) => x.kind === kind && !clean(x))) {
      const tie = live.filter((x) => x.kind === kind && clean(x) && x.at > r.at && independent(x.session) && x.session !== D && x.session !== r.session);
      if (new Set(tie.map((x) => x.session)).size < 2) disputes.push(`ops:disputed:${kind}:${r.session}`);
    }
  }
  // self-verification never counts (any PR, delegated or not)
  for (const r of live) if (r.kind !== "decision" && impl.has(r.session) && clean(r)) pending.push(`ops:self-${r.kind}:${r.session}`);

  if (delegable) {
    if (implementers === null) pending.push("ops:implementers-unreadable");
    else if (unattributed > 0) pending.push("ops:implementers-unknown");
    // a dissent the parsers cannot attribute still holds: a record line that does not parse, or a failing verification
    // without session=, at this head (or naming no sha), unless a valid record of that kind follows it here
    const kindOf = { "MJU-FIND-VERIFY": "verify", "MJU-FIND-SECURITY": "security", "MJU-FIND-DECISION": "decision" };
    for (const m of all.filter((r) => r.kind === "malformed" && (r.sha === null || shas.includes(r.sha)))) {
      if (!here.some((r) => r.kind === kindOf[m.marker] && r.at > m.at)) pending.push(`ops:malformed-record:${kindOf[m.marker]}`);
    }
    for (const v of here.filter((r) => r.kind === "verify" && !r.session && !clean(r))) {
      if (!here.some((r) => r.kind === "verify" && clean(r) && r.at > v.at)) pending.push("ops:disputed:verify:no-session");
    }
    const verify = live.filter((r) => r.kind === "verify" && passes(r) && independent(r.session) && r.session !== D);
    const security = live.filter((r) => r.kind === "security" && passes(r) && independent(r.session) && r.session !== D);
    if (!verify.length) pending.push("ops:verify-high-session-missing");
    if (!security.length) pending.push("ops:security-missing");
    // what the harness cannot judge (routine vs substantive privacy change, policy coverage) the reviewer attests in scope
    else for (const t of attests) if (!security.some((r) => String(r.scope ?? "").split(/[\s,;]+/).includes(t))) pending.push(`ops:attest-missing:${t}`);
    if (!deciders.length) pending.push("ops:decision-missing");
    else if (!decision) pending.push("ops:decision-model");
    else {
      const reviewedAt = [...verify, ...security].map((r) => r.at).sort().pop();
      if (reviewedAt && decision.at < reviewedAt) pending.push("ops:decision-before-review");
    }
    const basis = { decision: decision && { session: D, model: decision.model, url: decision.url, basis: decision.basis },
      verify: verify[0] ? { session: verify[0].session, url: verify[0].url } : null,
      security: security[0] ? { session: security[0].session, url: security[0].url } : null,
      implementers: [...impl] };
    const blocking = [...pending, ...disputes, ...hold];
    // an independent security review of the current head, whatever owner class it names (merge-guard: once escalated,
    // only such a review makes ops:security-missing moot; PR 158 verification blocker 1)
    const securityReviewed = live.some((r) => r.kind === "security" && clean(r) && independent(r.session) && r.session !== D);
    return { ok: !blocking.length && !escalated.length, escalated, hold, pending: [...new Set([...pending, ...disputes])], basis, securityReviewed };
  }
  return { ok: !disputes.length && !hold.length && !escalated.length && !pending.length, escalated, hold, pending: [...new Set([...pending, ...disputes])], basis: null };
}

/** Pure. The kill switch: anything but exactly "off" keeps delegation on (the owner's merge of the policy enabled it). */
export const delegationOn = (value) => value !== "off";

/**
 * Read what evaluateDelegation needs for one loaded PR (github-read.loadPr result): the records in its comments and
 * the implementing sessions from its commits. Returns the input, or a fail-closed input on read errors.
 */
export async function loadDelegationInput(repo, loaded, ghGetAsync) {
  const { pr, comments, inherited, commentsComplete } = loaded;
  const shas = [pr.head.sha, ...(inherited?.sha ? [inherited.sha] : [])];
  let implementers = null, unattributed = 0;
  try {
    const commits = await ghGetAsync(`repos/${repo}/pulls/${pr.number}/commits?per_page=100`, { maxPages: 3 });
    if (Array.isArray(commits) && (!Number.isInteger(pr.commits) || commits.length >= pr.commits)) { implementers = implementerSessions(commits); unattributed = unattributedCommits(commits); }
  } catch { implementers = null; }
  // the lockfile at the head (its patch is usually too large for the files API): every package from the npm registry
  // with an integrity hash (2026-12-17 independent verification, recommendation 5)
  let dependencies = [];
  const lock = (loaded.files ?? []).find((f) => f.filename === "package-lock.json" && f.status !== "removed");
  if (lock) {
    try {
      const blob = await ghGetAsync(`repos/${repo}/git/blobs/${lock.sha}`);
      dependencies = lockfileIssues(Buffer.from(String(blob?.content ?? ""), "base64").toString("utf8"));
    } catch { dependencies = ["lockfile-unreadable"]; }
  }
  return { records: commentsComplete === false ? [] : collectRecords(comments), shas, implementers, unattributed, dependencies, commentsComplete: commentsComplete !== false };
}

/** Pure. One line for the step summary and the ledger. */
export function describeDelegation(d) {
  if (!d) return "위임 판정 없음";
  const b = d.basis;
  const who = b?.decision ? `decision=${b.decision.session.slice(-6)}(${b.decision.model}) verify=${b.verify?.session.slice(-6) ?? "-"} security=${b.security?.session.slice(-6) ?? "-"} implementers=${b.implementers.map((s) => s.slice(-6)).join("+") || "-"}` : "";
  return [d.ok ? "위임 충족" : "위임 미충족", ...d.escalated, ...d.hold, ...d.pending, who].filter(Boolean).join(" ");
}
