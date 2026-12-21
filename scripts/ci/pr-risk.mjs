#!/usr/bin/env node
/**
 * MJU Find PR risk class (docs/operations/DELIVERY-POLICY.md §3). Ported from YachtLab scripts/ci/pr-risk.mjs and
 * re-mapped to this repository's paths. Prints `risk=<low|medium|high>` and the reasons.
 *
 * It decides how much INDEPENDENT VERIFICATION a PR needs. It never lowers what CI runs (scripts/ci/verify.sh runs
 * everything on every PR) and never replaces the owner's review and merge.
 *
 *   low    docs, wording, pure style/asset, comment/whitespace-only code, tests only
 *   medium ordinary features, UI/UX, search, statistics, admin read views, ordinary scripts
 *   high   auth, permissions, personal data, admin writes, DB schema/migrations/raw SQL, deletion, secrets,
 *          CI/CD, deployment and the agent permission boundary (.claude/), dependencies, security headers
 *
 * Input: changed files WITH patches (GitHub `GET /pulls/{n}/files`). A missing patch is never treated as low.
 *
 * Usage: node scripts/ci/pr-risk.mjs <files.json | -> [--json]   (array of {filename, patch?, status?})
 *        node scripts/ci/pr-risk.mjs --pr <n> [--repo owner/name] [--json]
 */
import { readFileSync } from "node:fs";

export const RISKS = ["low", "medium", "high"];
const rank = (r) => RISKS.indexOf(r);

/** Always high, whatever the diff says: trust boundaries, auth, data model, deployment, dependencies. */
export const HIGH_PATHS = [
  [/^\.github\//, "CI/CD·저장소 보호"],
  [/^\.claude\//, "에이전트 권한 경계"],
  [/^scripts\/(ci|deployments|db|backup|cloud)\//, "CI·배포·DB·백업 도구"],
  [/^prisma\//, "DB 스키마·마이그레이션"],
  [/^prisma7?\.config\.ts$/, "DB 설정"],
  [/^(package|package-lock|npm-shrinkwrap)\.json$/, "의존성"],
  // Any package.json: Node resolves a bare import through the nearest package.json's own `name`/`exports`
  // (self-reference) before node_modules, so scripts/package.json could redirect the deploy job's `pg`/`jiti`.
  [/(^|\/)package\.json$/, "패키지 해석(자기 참조, 배포 작업이 import)"],
  [/^(vercel\.json|next\.config\.ts)$/, "배포·보안 헤더 설정"],
  [/^(\.vercelignore|\.npmrc)$/, "배포 업로드 범위·패키지 설치 설정"],
  // The deploy job (VERCEL_TOKEN in its environment) resolves bare imports (`pg`, `jiti`) from the nearest
  // node_modules above the importing file, loads .env through `dotenv/config` (prisma7.config.ts), and the
  // Vercel CLI builds and runs vercel.{ts,mts,js,mjs,cjs} config files: none of those may be auto-merged.
  [/(^|\/)node_modules(\/|$)/, "패키지 해석 경로(배포 작업이 import)"],
  [/(^|\/)\.env/, "환경 변수 파일(dotenv가 토큰 작업에 주입)"],
  [/^vercel\.(ts|mts|js|mjs|cjs|toml)$/, "Vercel CLI가 실행하는 설정 파일"],
  [/^certs\//, "운영·Preview DB 인증서(CA)"],
  [/^src\/lib\/devstats\/vercelDeployment\.mjs$/, "배포 도구(deploy.mjs·record.mjs)가 토큰과 함께 실행하는 코드"],
  [/^src\/proxy\.ts$/, "요청 프록시(인증·보안 헤더)"],
  [/^src\/lib\/(auth|permissions|security|identity|externalAccess|rateLimit|retention|db|supabase|storage|moderation)\//, "인증·권한·개인정보·보안·저장소"],
  [/^src\/app\/api\/(auth|admin|upload|me|chat)\//, "인증·관리자·업로드·채팅 API"],
  [/^src\/app\/\(auth\)\//, "인증 화면"],
  [/^src\/app\/\(main\)\/admin\//, "관리자 화면"],
];

/** Changed-line content that makes application code high risk whatever its path. */
export const HIGH_CONTENT = /\b(session|token|secret|password|credential|cookie|csrf|AUTH_SECRET|SERVICE_ROLE|hasPermission|requirePermission|isAdmin|GRANT|REVOKE|deleteMany|\$executeRaw(Unsafe)?|\$queryRaw(Unsafe)?|DELETE\s+FROM|DROP\s+(TABLE|COLUMN|INDEX)|TRUNCATE|studentId|phone|email|realName|withdraw)\b/i;

// Only line comments and block comments that open AND close on the same line. A bare `/*`, `*/` or a line starting with
// `*` is NOT treated as a comment: it can wrap live code in a comment, or be a multiplication continuation line.
const COMMENT_ONLY = /^\s*(\/\/.*|\/\*.*\*\/\s*|\{\s*\/\*.*\*\/\s*\}\s*)$/;
const BLOCK_DELIMITER = /\/\*|\*\//;

export function changedLines(patch) {
  return String(patch ?? "").split("\n").filter((l) => /^[+-]/.test(l) && !/^(\+\+\+|---)/.test(l)).map((l) => l.slice(1));
}

/** True when every changed line is blank or a comment (code and CSS only). Unknown diff ⇒ false. */
export function isNoBehaviourChange(file) {
  if (typeof file.patch !== "string" || !file.patch) return false;
  if (!/\.(m?[jt]sx?|css)$/i.test(file.filename)) return false;
  return changedLines(file.patch).every((l) => !l.trim() || (COMMENT_ONLY.test(l) && !BLOCK_DELIMITER.test(l.replace(/^\s*\/\*.*?\*\//, ""))));
}

export const isDocPath = (p) => /^docs\//.test(p) || (/\.md$/i.test(p) && !/^(src|public|prisma)\//.test(p) && !/^(AGENTS|CLAUDE)\.md$/.test(p));
/** AGENTS.md/CLAUDE.md change what agents may do: policy text, reviewed like code (medium), never low. */
export const isPolicyDoc = (p) => /^(AGENTS|CLAUDE)\.md$/.test(p);
/**
 * Documents agents read as instructions or state at the start of every task (AGENTS.md "작업 시작점") and task records
 * (approvals, waits): an agent must not be able to merge a "승인 받음" record or a changed hand-over after CI alone.
 * medium = independent verification; approval changes in task records are owner-merge (merge-guard.mjs).
 */
export const isAgentDirective = (p) => /^docs\/tasks\/[^/]+\.json$/.test(p) || /^docs\/(operations\/handover|PROJECT_CONTEXT|CLOUD_DEVELOPMENT)\.md$/.test(p)
  // decides which model implements, verifies and reviews: never merged after CI alone
  || p === "docs/operations/model-registry.json";
// SVG can carry script and CSS can load remote resources (`@import`, `url()`), so those are judged by content below.
const isStyleAsset = (p) => /\.(css|png|webp|jpe?g|gif|woff2?|ico)$/i.test(p);
const CSS_REMOTE = /@import|url\s*\(/i;
const isTestOnly = (p) => /\.test\.(m?[jt]sx?)$/.test(p) || /^tests?\//.test(p);
/**
 * Test files run in agent sessions (`npx vitest`, `verify.sh`, allowed without a prompt) with the session's GitHub
 * credentials, which the cloud proxy attaches to every request (2026-12-17 delegation re-verification: a test file
 * calling the merge API classified low). A test that adds process or network calls is never low: high verification.
 */
export const SESSION_EXEC = /\b(child_process|execFile(Sync)?|execSync|spawn(Sync)?|fetch|XMLHttpRequest|undici|WebSocket|net\.connect|tls\.connect|https?\.(request|get)|api\.github\.com|GH_TOKEN|GITHUB_TOKEN|GH_CONFIG_DIR|eval)\b|\bnew\s+Function\b/;

/**
 * @param {{filename: string, patch?: string, status?: string}[]} files
 * @returns {{risk: "low"|"medium"|"high", reasons: string[], files: number}}
 */
export function classifyRisk(files) {
  const list = (files ?? []).filter((f) => f && typeof f.filename === "string");
  if (list.length === 0) return { risk: "high", reasons: ["변경 목록을 읽지 못함(빈 목록은 high로 처리)"], files: 0 };
  const reasons = [];
  let risk = "low";
  const raise = (r, why) => {
    if (rank(r) > rank(risk)) risk = r;
    if (!reasons.includes(why)) reasons.push(why);
  };
  for (const f of list) {
    const p = f.filename;
    // A rename is judged by BOTH names: moving a trust-boundary file out of its directory must not lower the class.
    const names = [p, f.previous_filename].filter((n) => typeof n === "string" && n);
    const high = names.map((n) => [n, HIGH_PATHS.find(([re]) => re.test(n))]).find(([, h]) => h);
    if (high) { raise("high", `${high[1][1]}: ${high[0]}${names.length > 1 ? ` (이름 변경 ${names[1]} → ${p})` : ""}`); continue; }
    if (names.some(isPolicyDoc)) { raise("medium", `에이전트 정책 문서: ${names.find(isPolicyDoc)}`); continue; }
    if (names.some(isAgentDirective)) { raise("medium", `에이전트 지시·작업 기록 문서: ${names.find(isAgentDirective)}`); continue; }
    if (names.length > 1 && !names.every((n) => isDocPath(n) || isTestOnly(n) || isStyleAsset(n))) { raise("medium", `코드 파일 이름 변경: ${names[1]} → ${p}`); continue; }
    if (isTestOnly(p) && !isDocPath(p)) {
      if (typeof f.patch !== "string") { raise("medium", `시험 차이를 읽지 못해 low로 보지 않음: ${p}`); continue; }
      const added = String(f.patch).split("\n").filter((l) => /^\+(?!\+\+)/.test(l)).map((l) => l.slice(1));
      if (added.some((l) => !COMMENT_ONLY.test(l) && SESSION_EXEC.test(l))) raise("high", `세션에서 실행되는 시험의 프로세스·네트워크 호출: ${p}`);
      // SESSION_EXEC is a heuristic (2026-12-17 fourth verification: 11 of 13 evasions passed it, e.g. an imported
      // helper, a computed dynamic import, vm, AsyncFunction, createRequire). A test change that is not purely comments
      // is never low: it gets an independent (medium) verification. The session sandbox (HARDENING.md) is the actual
      // control: test code there runs offline.
      else if (added.some((l) => !COMMENT_ONLY.test(l)) || changedLines(f.patch).some((l) => !COMMENT_ONLY.test(l))) raise("medium", `시험 코드 변경(독립 검증 필요): ${p}`);
      continue;
    }
    if (isDocPath(p)) continue;
    if (/\.css$/i.test(p) && (typeof f.patch !== "string" || changedLines(f.patch).some((l) => CSS_REMOTE.test(l)))) { raise("medium", `CSS 외부 자원·import 변경: ${p}`); continue; }
    if (isStyleAsset(p)) { raise("low", `스타일·자원: ${p}`); continue; }
    if (/\.svg$/i.test(p)) { raise("medium", `SVG(스크립트 포함 가능): ${p}`); continue; }
    if (isNoBehaviourChange(f)) { raise("low", "주석·공백만 바뀐 파일 있음"); continue; }
    if (typeof f.patch !== "string") { raise("medium", `차이를 읽지 못해 low로 보지 않음: ${p}`); continue; }
    if (f.status === "removed" && /^src\/app\/api\//.test(p)) { raise("high", `API 삭제: ${p}`); continue; }
    if (/^(src|scripts)\//.test(p) && changedLines(f.patch).some((l) => !COMMENT_ONLY.test(l) && HIGH_CONTENT.test(l))) raise("high", `인증·개인정보·삭제·원시 SQL 관련 줄 변경: ${p}`);
    else raise("medium", `동작 변경: ${p}`);
  }
  if (risk === "low" && reasons.length === 0) reasons.push("문서·시험 전용");
  return { risk, reasons, files: list.length };
}

/**
 * Advisory verification level L0~L4 (docs/operations/RISK-TIERS.md). It NEVER feeds a merge gate: merge-guard and
 * merge-readiness keep using `risk`. Computed from the same diff; uncertain ⇒ higher level.
 *  L0 docs/comments/tests only · L1 style/assets only · L2 ordinary features · L3 data-integrity and personal-data
 *  domains (auth, returns, thanks/feedback, statistics, chat, admin) · L4 production, DB, permission boundary,
 *  deploy pipeline, auto-merge/delegation policy.
 */
const L4_PATHS = [/^\.github\//, /^\.claude\//, /^scripts\/(ci|deployments|db|backup|cloud)\//, /^prisma\//, /^prisma7?\.config\.ts$/, /(^|\/)package(-lock)?\.json$/, /^(vercel\.json|next\.config\.ts|src\/proxy\.ts|\.vercelignore|\.npmrc)$/, /^certs\//, /^(AGENTS|CLAUDE)\.md$/, /^docs\/operations\/(DELIVERY-POLICY|DECISION-AUTHORITY|AUTO-MERGE|RISK-TIERS|PERMISSIONS|HARDENING)\.md$/, /^docs\/tasks\/[^/]+\.json$/];
const L3_PATHS = [/^src\/lib\/(auth|permissions|security|identity|externalAccess|rateLimit|retention|moderation|chat|thanks|feedback|metrics|report|user)\//, /^src\/app\/api\//, /^src\/app\/\(auth\)\//, /^src\/app\/\(main\)\/admin\//, /(return|thank|stat|ownership|withdraw)/i];

/** @param {{filename: string, previous_filename?: string}[]} files @param {{risk: string}} result */
export function levelOf(files, result) {
  const names = (files ?? []).flatMap((f) => [f?.filename, f?.previous_filename]).filter((n) => typeof n === "string" && n);
  const l4 = names.some((n) => L4_PATHS.some((re) => re.test(n)));
  if (names.length === 0 || l4) return "L4";
  if (result.risk === "high") return "L3";
  if (names.some((n) => /^src\//.test(n) && !isTestOnly(n) && L3_PATHS.some((re) => re.test(n)))) return "L3";
  if (result.risk === "medium") return "L2";
  if (names.every((n) => isDocPath(n) || isTestOnly(n))) return "L0";
  return names.every((n) => isDocPath(n) || isTestOnly(n) || isStyleAsset(n)) ? "L1" : "L0";
}

if (process.argv[1] && import.meta.filename === process.argv[1]) {
  const args = process.argv.slice(2);
  let files = [];
  if (args.includes("--pr")) {
    // Not github-read.mjs: it imports merge-readiness.mjs, which imports this module while its top-level await is still
    // pending → Node ends with "unsettled top-level await" (exit 13) and `--pr` never printed a result (2026-12-16).
    const { execFileSync } = await import("node:child_process");
    const i = args.indexOf("--repo");
    const repo = i >= 0 ? args[i + 1] : process.env.GITHUB_REPOSITORY || "oyueo-mm/mju-lost-found";
    const n = Number(args[args.indexOf("--pr") + 1]);
    if (!/^[\w.-]+\/[\w.-]+$/.test(repo ?? "") || !Number.isInteger(n) || n <= 0) { console.error("usage: pr-risk.mjs --pr <n> [--repo owner/name] [--json]"); process.exit(2); }
    for (let page = 1; page <= 30; page += 1) {
      const rows = JSON.parse(execFileSync("gh", ["api", "-X", "GET", `repos/${repo}/pulls/${n}/files?per_page=100&page=${page}`], { encoding: "utf8", maxBuffer: 64 << 20 }));
      files.push(...rows);
      if (rows.length < 100) break;
    }
  } else {
    try { files = JSON.parse(readFileSync(args[0] && args[0] !== "-" ? args[0] : 0, "utf8")); } catch { files = []; }
  }
  const r = classifyRisk(files);
  const level = levelOf(files, r);
  if (args.includes("--json")) console.log(JSON.stringify({ ...r, level }));
  else { console.log(`risk=${r.risk}`); console.log(`level=${level} (참고용, 병합 게이트는 risk만 본다)`); for (const why of r.reasons) console.log(`reason=${why}`); }
}
