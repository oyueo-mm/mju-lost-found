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
 * `high:infra:` on non-reserved paths, `policy:` on non-reserved documents) merges without the owner when, at the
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
 * Usage:
 *   node scripts/ci/delegation.mjs brief --pr <n> [--repo owner/name] [--json]   what the PR needs, who acts next
 *   node scripts/ci/delegation.mjs format decision --sha <40> --decision merge --session <id> --model <id> --basis "..." [--owner none]
 *   node scripts/ci/delegation.mjs format security --sha <40> --session <id> --scope "..." [--result pass] [--blockers 0] [--owner none]
 *   node scripts/ci/delegation.mjs ledger [--days 7] [--repo owner/name] [--json]   decisions and results of merged PRs
 * Read-only: it never posts. Agents post the printed line as a PR comment (gh api .../issues/<n>/comments).
 */
import { parseVerification } from "./verification.mjs";

/** Owner classes a record may name; any of them sends the PR to the owner. */
export const OWNER_CLASSES = ["boundary", "data", "cost", "privacy", "production"];

/**
 * Paths only the owner may merge, whatever the records say. [pattern, class, why]. Changing this list is itself a
 * change to scripts/ci/ (reserved).
 */
export const RESERVED_PATHS = [
  [/^scripts\/ci\//, "boundary", "판정·병합·검증 게이트(scripts/ci)"],
  [/^\.github\/(?!workflows\/)/, "boundary", ".github 설정·소유자 설정 도구"],
  [/^\.claude\//, "boundary", "에이전트 권한 경계(.claude)"],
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
  [/^vercel\.(json|ts|mts|js|mjs|cjs|toml)$/, "cost", "Vercel 설정(크론·함수·지역)"],
  [/^src\/app\/\(policy\)\//, "privacy", "개인정보처리방침·이용약관"],
  [/^src\/app\/\(auth\)\/privacy-consent\/consentText\.ts$/, "privacy", "개인정보 수집 동의 문구"],
];

/** Pure. [class, why] when a path is reserved, else null. */
export function reservedPath(p) {
  const hit = RESERVED_PATHS.find(([re]) => re.test(String(p ?? "")));
  return hit ? [hit[1], hit[2]] : null;
}

/**
 * New personal-data fields (owner class privacy): added schema or migration lines that name a personal attribute.
 * A mechanical backstop under the security review, which judges collection in application code.
 */
const PII_WORDS = new Set(["email", "phone", "mobile", "birth", "birthday", "birthdate", "address", "ip", "passport", "resident", "ssn"]);
const PII_PAIRS = new Set(["student id", "student no", "student number", "real name", "device id", "user agent", "e mail"]);
const SCHEMA_FILE = /^prisma\/(schema\.prisma|migrations\/.+\.sql)$/;

/** Pure. True when an identifier-bearing line names a personal attribute (camelCase and snake_case split into words). */
export function namesPersonalData(line) {
  const words = String(line ?? "").replace(/([a-z0-9])([A-Z])/g, "$1 $2").split(/[^A-Za-z0-9]+/).filter(Boolean).map((w) => w.toLowerCase());
  return words.some((w, i) => PII_WORDS.has(w) || PII_PAIRS.has(`${w} ${words[i + 1]}`));
}

/** Pure. Reserved-path and personal-data reasons for a PR's files: `reserved:<class>:<path>`. */
export function reservedReasons(files) {
  const out = [];
  for (const f of files ?? []) {
    for (const n of [f.filename, f.previous_filename].filter(Boolean)) {
      const r = reservedPath(n);
      if (r) out.push(`reserved:${r[0]}:${n}`);
    }
    if (SCHEMA_FILE.test(f.filename ?? "")) {
      if (typeof f.patch !== "string") out.push(`reserved:privacy:unreadable:${f.filename}`);
      else if (f.patch.split("\n").some((l) => /^\+(?!\+\+)/.test(l) && !/^\+\s*(--|\/\/)/.test(l) && namesPersonalData(l.slice(1)))) out.push(`reserved:privacy:${f.filename}`);
    }
  }
  return [...new Set(out)];
}

/**
 * Pure. Split merge-guard owner reasons into reserved (owner) and delegable (operations decision). `infra` and `policy`
 * are merge-guard's INFRA_PATHS and OWNER_MERGE_PATHS (passed in, so this module never imports merge-guard).
 * Unknown reasons are reserved (fail-closed).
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
    if (r === "high") delegable.push("high");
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
    for (const parse of [parseVerifyRecord, parseSecurity, parseDecision]) {
      const r = parse(c.body);
      if (r) out.push({ ...r, edited, at: c.created_at, url: c.html_url ?? null, id: c.id ?? null });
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
export function evaluateDelegation({ records, shas, implementers, delegable }) {
  const here = [...(records ?? [])].filter((r) => shas.includes(r.sha)).sort((a, b) => String(b.at).localeCompare(String(a.at)));
  const pending = [];
  // newest record per (kind, session). Decision and security records always carry a session (parsers require it);
  // a verify record without one counts for readiness (merge-readiness) but never here.
  const newest = new Map();
  for (const r of here) {
    if (!r.session) continue;
    const k = `${r.kind}|${r.session}`;
    if (!newest.has(k)) newest.set(k, r);
  }
  const live = [...newest.values()];
  // an escalation or a hold stands until the SAME session posts a newer record of that kind without it
  const escalated = [...new Set(live.filter(escalation).map((r) => `escalated:${r.kind}:${r.owner !== "none" ? r.owner : "owner"}`))];
  const hold = live.filter((r) => r.kind === "decision" && r.decision === "hold" && !r.edited).map((r) => `ops:hold:${r.session}`);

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
    const verify = live.filter((r) => r.kind === "verify" && passes(r) && independent(r.session) && r.session !== D);
    const security = live.filter((r) => r.kind === "security" && passes(r) && independent(r.session) && r.session !== D);
    if (!verify.length) pending.push("ops:verify-high-session-missing");
    if (!security.length) pending.push("ops:security-missing");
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
    return { ok: !blocking.length && !escalated.length, escalated, hold, pending: [...new Set([...pending, ...disputes])], basis };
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
  let implementers = null;
  try {
    const commits = await ghGetAsync(`repos/${repo}/pulls/${pr.number}/commits?per_page=100`, { maxPages: 3 });
    if (Array.isArray(commits) && (!Number.isInteger(pr.commits) || commits.length >= pr.commits)) implementers = implementerSessions(commits);
  } catch { implementers = null; }
  return { records: commentsComplete === false ? [] : collectRecords(comments), shas, implementers, commentsComplete: commentsComplete !== false };
}

/** Pure. One line for the step summary and the ledger. */
export function describeDelegation(d) {
  if (!d) return "위임 판정 없음";
  const b = d.basis;
  const who = b?.decision ? `decision=${b.decision.session.slice(-6)}(${b.decision.model}) verify=${b.verify?.session.slice(-6) ?? "-"} security=${b.security?.session.slice(-6) ?? "-"} implementers=${b.implementers.map((s) => s.slice(-6)).join("+") || "-"}` : "";
  return [d.ok ? "위임 충족" : "위임 미충족", ...d.escalated, ...d.hold, ...d.pending, who].filter(Boolean).join(" ");
}

// ── CLI ──────────────────────────────────────────────────────────────────────────────────────────────────────────
if (process.argv[1] && import.meta.filename === process.argv[1]) {
  const args = process.argv.slice(2);
  const val = (k) => (args.includes(k) ? args[args.indexOf(k) + 1] : null);
  const cmd = args[0];
  if (cmd === "format") {
    const kind = args[1];
    const line = kind === "decision"
      ? formatDecision({ sha: val("--sha"), decision: val("--decision") ?? "merge", owner: val("--owner") ?? "none", model: val("--model"), session: val("--session"), basis: val("--basis") })
      : formatSecurity({ sha: val("--sha"), result: val("--result") ?? "pass", blockers: val("--blockers") ?? 0, owner: val("--owner") ?? "none", session: val("--session"), scope: val("--scope") });
    console.log(line);
  } else if (cmd === "brief" || cmd === "ledger") {
    const gh = await import("./github-read.mjs");
    const guard = await import("./merge-guard.mjs");
    const { evaluate } = await import("./merge-readiness.mjs");
    const repo = gh.repoFromArgs(args);
    const judge = async (n) => {
      const l = await gh.loadPr(repo, n);
      const readiness = evaluate(l);
      const approvals = await guard.loadApprovalChanges(repo, l.pr, l.files, gh.ghGetAsync);
      const workflows = await guard.loadWorkflowAudit(repo, l.pr, l.files, gh.ghGetAsync);
      const isolation = await guard.readIsolation(repo, gh.ghGetAsync);
      const input = await loadDelegationInput(repo, l, gh.ghGetAsync);
      const d = guard.guardDecision(readiness, { author: l.pr.user?.login, files: l.files, approvals, isolation, workflows, delegation: input });
      return { number: n, title: l.pr.title, head: l.pr.head.sha, merged: l.pr.merged === true, risk: readiness.risk, state: d.state, description: d.description, owner: d.owner, ops: d.ops, delegated: d.delegated, records: input.records.filter((r) => input.shas.includes(r.sha)).map((r) => ({ kind: r.kind, session: r.session, at: r.at, url: r.url, pass: passes(r) })) };
    };
    if (cmd === "brief") {
      const r = await judge(Number(val("--pr")));
      if (args.includes("--json")) console.log(JSON.stringify(r, null, 2));
      else {
        console.log(`#${r.number} ${r.state} risk=${r.risk} head=${r.head.slice(0, 7)}: ${r.description}`);
        if (r.owner.length) console.log(`  소유자: ${r.owner.join(", ")}`);
        if (r.ops.length) console.log(`  운영 판단 필요: ${r.ops.join(", ")}`);
        if (r.delegated) console.log(`  위임 병합 근거: ${JSON.stringify(r.delegated)}`);
        for (const x of r.records) console.log(`  기록 ${x.kind} ${x.pass ? "pass" : "not-pass"} ${x.session ?? "(session 없음)"} ${x.at} ${x.url ?? ""}`);
      }
    } else {
      const days = Number(val("--days") ?? 7);
      const since = Date.now() - days * 86400000;
      const closed = await gh.ghGetAsync(`repos/${repo}/pulls?state=closed&base=vercel&sort=updated&direction=desc&per_page=100`);
      const merged = (closed ?? []).filter((p) => p.merged_at && Date.parse(p.merged_at) >= since);
      const rows = [];
      for (const p of merged) {
        const comments = await gh.ghGetAsync(`repos/${repo}/issues/${p.number}/comments`, { maxPages: 30 });
        const recs = collectRecords(comments).filter((r) => r.sha === p.head.sha);
        const note = (comments ?? []).find((c) => /<!-- mju-automerge:merged:/.test(c.body ?? ""));
        rows.push({ number: p.number, title: p.title, merged_at: p.merged_at, merged_by: p.merged_by?.login ?? null, head: p.head.sha,
          decision: recs.find((r) => r.kind === "decision") ?? null, verify: recs.find((r) => r.kind === "verify") ?? null, security: recs.find((r) => r.kind === "security") ?? null,
          result: note ? note.html_url : null });
      }
      if (args.includes("--json")) console.log(JSON.stringify(rows, null, 2));
      else for (const r of rows) console.log(`#${r.number} ${r.merged_at} by ${r.merged_by} decision=${r.decision?.decision ?? "-"}(${r.decision?.session?.slice(-6) ?? "-"}) verify=${r.verify?.result ?? "-"} security=${r.security?.result ?? "-"} ${r.title}`);
    }
  } else {
    console.error("usage: delegation.mjs brief --pr <n> | format decision|security ... | ledger [--days 7]");
    process.exit(2);
  }
}
