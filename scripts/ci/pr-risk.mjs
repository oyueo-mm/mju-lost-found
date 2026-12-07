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
  [/^(package|package-lock)\.json$/, "의존성"],
  [/^(vercel\.json|next\.config\.ts)$/, "배포·보안 헤더 설정"],
  [/^src\/proxy\.ts$/, "요청 프록시(인증·보안 헤더)"],
  [/^src\/lib\/(auth|permissions|security|identity|externalAccess|rateLimit|retention|db)\//, "인증·권한·개인정보·보안"],
  [/^src\/app\/api\/(auth|admin|upload|me)\//, "인증·관리자·업로드 API"],
  [/^src\/app\/\(auth\)\//, "인증 화면"],
  [/^src\/app\/\(main\)\/admin\//, "관리자 화면"],
];

/** Changed-line content that makes application code high risk whatever its path. */
export const HIGH_CONTENT = /\b(session|token|secret|password|credential|cookie|csrf|AUTH_SECRET|SERVICE_ROLE|hasPermission|requirePermission|isAdmin|GRANT|REVOKE|deleteMany|\$executeRaw(Unsafe)?|\$queryRaw(Unsafe)?|DELETE\s+FROM|DROP\s+(TABLE|COLUMN|INDEX)|TRUNCATE|studentId|phone|email|realName|withdraw)\b/i;

const COMMENT_ONLY = /^\s*(\/\/|\/\*|\*\/?(\s|$)|\{\s*\/\*.*\*\/\s*\}\s*$)/;

export function changedLines(patch) {
  return String(patch ?? "").split("\n").filter((l) => /^[+-]/.test(l) && !/^(\+\+\+|---)/.test(l)).map((l) => l.slice(1));
}

/** True when every changed line is blank or a comment (code and CSS only). Unknown diff ⇒ false. */
export function isNoBehaviourChange(file) {
  if (typeof file.patch !== "string" || !file.patch) return false;
  if (!/\.(m?[jt]sx?|css)$/i.test(file.filename)) return false;
  return changedLines(file.patch).every((l) => !l.trim() || COMMENT_ONLY.test(l));
}

export const isDocPath = (p) => /^docs\//.test(p) || (/\.md$/i.test(p) && !/^(src|public|prisma)\//.test(p) && !/^(AGENTS|CLAUDE)\.md$/.test(p));
/** AGENTS.md/CLAUDE.md change what agents may do: policy text, reviewed like code (medium), never low. */
export const isPolicyDoc = (p) => /^(AGENTS|CLAUDE)\.md$/.test(p);
const isStyleAsset = (p) => /\.(css|svg|png|webp|jpe?g|gif|woff2?|ico)$/i.test(p);
const isTestOnly = (p) => /\.test\.(m?[jt]sx?)$/.test(p) || /^tests?\//.test(p);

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
    const high = HIGH_PATHS.find(([re]) => re.test(p));
    if (high) { raise("high", `${high[1]}: ${p}`); continue; }
    if (isPolicyDoc(p)) { raise("medium", `에이전트 정책 문서: ${p}`); continue; }
    if (isDocPath(p) || isTestOnly(p)) continue;
    if (isStyleAsset(p)) { raise("low", `스타일·자원: ${p}`); continue; }
    if (isNoBehaviourChange(f)) { raise("low", "주석·공백만 바뀐 파일 있음"); continue; }
    if (typeof f.patch !== "string") { raise("medium", `차이를 읽지 못해 low로 보지 않음: ${p}`); continue; }
    if (f.status === "removed" && /^src\/app\/api\//.test(p)) { raise("high", `API 삭제: ${p}`); continue; }
    if (/^(src|scripts)\//.test(p) && changedLines(f.patch).some((l) => !COMMENT_ONLY.test(l) && HIGH_CONTENT.test(l))) raise("high", `인증·개인정보·삭제·원시 SQL 관련 줄 변경: ${p}`);
    else raise("medium", `동작 변경: ${p}`);
  }
  if (risk === "low" && reasons.length === 0) reasons.push("문서·시험 전용");
  return { risk, reasons, files: list.length };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const args = process.argv.slice(2);
  let files = [];
  if (args.includes("--pr")) {
    const { ghGet, repoFromArgs } = await import("./github-read.mjs");
    files = ghGet(`repos/${repoFromArgs(args)}/pulls/${Number(args[args.indexOf("--pr") + 1])}/files`, { maxPages: 30 });
  } else {
    try { files = JSON.parse(readFileSync(args[0] && args[0] !== "-" ? args[0] : 0, "utf8")); } catch { files = []; }
  }
  const r = classifyRisk(files);
  if (args.includes("--json")) console.log(JSON.stringify(r));
  else { console.log(`risk=${r.risk}`); for (const why of r.reasons) console.log(`reason=${why}`); }
}
