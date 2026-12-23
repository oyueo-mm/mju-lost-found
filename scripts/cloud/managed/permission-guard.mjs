#!/usr/bin/env node
// MJU Find 권한 가드: Claude Code PreToolUse(Bash) 훅. 명령 "문자열"이 아니라 실제로 실행될 동작을 판정한다.
// 클라우드에서는 환경 Setup script가 /opt/mju/permission-guard.mjs 로 고정 설치하고 관리 설정이 실행한다
// (저장소 변경이 곧바로 권한 판정 코드가 되지 않게). 로컬 세션은 저장소 .claude/settings.json이 이 파일을 직접 실행한다.
//
// 판정(셸 명령을 단순 명령 단위로 나눠 각각 분류한 뒤 합친다):
//   deny  : 소유자 전용 동작. PR 병합·리뷰 승인, 배포 승인(pending_deployments), Environments·Ruleset·보호 규칙·
//           시크릿·변수·협업자·Actions 권한 변경, vercel·main 직접 Push, Production 배포·롤백 워크플로 실행,
//           시크릿 반출(gh auth token, vercel env pull·vercel pull), 소유자 전용 설정 스크립트의 --apply.
//   ask   : 사람이 확인해야 하는 동작. 강제 Push·원격 브랜치 삭제, Production 배포·롤백 CLI, 운영 DB 작업,
//           마이그레이션 적용, 워크플로 재실행·디스패치, DB 클라이언트.
//   allow : 판정할 수 있는 안전한 동작으로만 이루어진 명령. gh api 조회(GET)와 이 저장소의 일반 PR 작업
//           (생성·수정·댓글·담당자·리뷰 요청·Draft 전환), vercel 조회, 롤백 dry-run, 설정 스크립트 dry-run.
//           다른 명령과 묶이면(파이프의 단순 필터 제외) allow를 내지 않는다. 나머지는 권한 규칙이 정한다.
//   (없음): 가드가 판단하지 않는다. 관리 설정의 allow/ask/deny 규칙과 권한 모드가 정한다.
// 훅은 deny·ask 규칙을 무를 수 없다(Claude Code는 훅의 allow 뒤에도 deny·ask 규칙을 평가한다).
// 오류가 나면 아무 판정도 내지 않는다(규칙과 모드가 그대로 적용). 출력에 명령의 비밀값을 싣지 않는다.

import { execFileSync, spawnSync } from "node:child_process";
import { realpathSync, existsSync, statSync, lstatSync, readlinkSync, readdirSync, readFileSync, accessSync, constants as fsConstants, mkdirSync, appendFileSync, openSync, fstatSync, readSync, closeSync } from "node:fs";
import nodePath, { posix } from "node:path";
import { tmpdir, homedir } from "node:os";
import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";

const REPO = "oyueo-mm/mju-lost-found";
// production: 릴리스 PR(소유자 병합)로만 바뀐다(2026-12-17 위임 체계 독립 검증 B2: 결정 없음 → 거부)
const PROTECTED_BRANCHES = new Set(["vercel", "main", "production"]);

// ── 셸 분해 ────────────────────────────────────────────────────────────────────────────────────────────────
// 단순 명령 목록과 위험 신호(치환, 변수, 파일 리다이렉션, 해석 실패)를 돌려준다. 완전한 셸 파서는 아니며,
// 모호하면 allow를 내지 않는 쪽으로만 기운다(deny·ask 판정은 보이는 단어로 한다).
export function parseShell(src) {
  const segments = [];
  const substs = [];
  let words = [];
  let redirects = [];
  let word = null;
  let hasVar = false;
  let unsafe = false;
  const pendingHeredocs = [];
  const endWord = () => { if (word !== null) { words.push(word); word = null; } };
  const endSeg = () => { endWord(); if (words.length || redirects.length) segments.push({ words, redirects }); words = []; redirects = []; };
  const add = (s) => { word = (word ?? "") + s; };
  // `(`로 시작하는 $( ... ) 의 끝을 찾는다(따옴표·중첩 고려).
  const matchParen = (i) => {
    let depth = 0;
    for (let j = i; j < src.length; j++) {
      const c = src[j];
      if (c === "\\") { j++; continue; }
      if (c === "'") { const k = src.indexOf("'", j + 1); if (k < 0) return -1; j = k; continue; }
      if (c === '"') { j++; while (j < src.length && src[j] !== '"') { if (src[j] === "\\") j++; j++; } continue; }
      if (c === "(") depth++;
      else if (c === ")") { depth--; if (depth === 0) return j; }
    }
    return -1;
  };
  const readDollar = (i) => {
    // i: '$' 위치. 반환: 다음 인덱스
    const n = src[i + 1];
    if (n === "(") {
      if (src[i + 2] === "(") { hasVar = true; const e = matchParen(i + 1); if (e < 0) { unsafe = true; return src.length; } add("$((...))"); return e + 1; }
      const e = matchParen(i + 1);
      if (e < 0) { unsafe = true; return src.length; }
      substs.push(src.slice(i + 2, e));
      add("$(...)");
      return e + 1;
    }
    if (n === "{" || n === "'" || /[A-Za-z0-9_@*#?$!-]/.test(n ?? "")) { hasVar = true; }
    add("$");
    return i + 1;
  };
  for (let i = 0; i < src.length; ) {
    const c = src[i];
    if (c === " " || c === "\t") { endWord(); i++; continue; }
    if (c === "\n") {
      endSeg();
      i++;
      while (pendingHeredocs.length) {
        const { delim, strip } = pendingHeredocs.shift();
        // 본문은 데이터: 구분자 줄까지 건너뛴다.
        for (;;) {
          if (i >= src.length) { break; }
          const nl = src.indexOf("\n", i);
          const line = src.slice(i, nl < 0 ? src.length : nl);
          i = nl < 0 ? src.length : nl + 1;
          if ((strip ? line.replace(/^\t+/, "") : line) === delim) break;
        }
      }
      continue;
    }
    if (c === "#" && word === null) { const nl = src.indexOf("\n", i); i = nl < 0 ? src.length : nl; continue; }
    if (c === "\\") { if (src[i + 1] === "\n") { i += 2; continue; } add(src[i + 1] ?? ""); i += 2; continue; }
    if (c === "'") { const k = src.indexOf("'", i + 1); if (k < 0) { unsafe = true; add(src.slice(i + 1)); i = src.length; continue; } add(src.slice(i + 1, k)); i = k + 1; continue; }
    if (c === '"') {
      add("");
      let j = i + 1;
      for (; j < src.length && src[j] !== '"'; ) {
        const d = src[j];
        if (d === "\\" && j + 1 < src.length && '"\\$`\n'.includes(src[j + 1])) { add(src[j + 1]); j += 2; continue; }
        if (d === "$") { j = readDollar(j); continue; }
        if (d === "`") { const k = src.indexOf("`", j + 1); if (k < 0) { unsafe = true; j = src.length; break; } substs.push(src.slice(j + 1, k)); add("`...`"); j = k + 1; continue; }
        add(d); j++;
      }
      if (j >= src.length) unsafe = true;
      i = j + 1;
      continue;
    }
    if (c === "$") { i = readDollar(i); continue; }
    if (c === "`") { const k = src.indexOf("`", i + 1); if (k < 0) { unsafe = true; i = src.length; continue; } substs.push(src.slice(i + 1, k)); add("`...`"); i = k + 1; continue; }
    if (c === ";" || c === "|" || c === "(" || c === ")") { endSeg(); i += src[i + 1] === c || (c === "|" && src[i + 1] === "&") ? 2 : 1; continue; }
    if (c === "&") {
      if (src[i + 1] === ">") { endWord(); i = readRedirect(i, "&>"); continue; }
      endSeg(); i += src[i + 1] === "&" ? 2 : 1; continue;
    }
    if (c === ">" || c === "<") {
      let fd = null;
      if (word !== null && /^\d+$/.test(word)) { fd = word; word = null; }
      endWord();
      let op = c;
      let j = i + 1;
      while (j < src.length && "<>&|-".includes(src[j]) && op.length < 3) { op += src[j]; j++; }
      i = readRedirect(i, op, fd);
      continue;
    }
    add(c); i++;
  }
  endSeg();
  if (pendingHeredocs.length) { /* 본문 없는 heredoc: 그대로 둔다 */ }
  return { segments, substs, hasVar, unsafe };

  function readRedirect(i, op, fd = null) {
    let j = i + op.length;
    // 대상 단어 읽기
    while (src[j] === " " || src[j] === "\t") j++;
    let target = "";
    let quoted = false;
    for (; j < src.length; j++) {
      const d = src[j];
      if (" \t\n;|&()<>".includes(d)) break;
      if (d === "\\" && j + 1 < src.length && src[j + 1] !== "\n") { target += src[j + 1]; j++; continue; } // bash처럼 역슬래시 뒤 글자는 그대로(.github\/workflows)
      if (d === "'" || d === '"') { quoted = true; const k = src.indexOf(d, j + 1); if (k < 0) { unsafe = true; j = src.length; break; } target += src.slice(j + 1, k); j = k; continue; }
      if (d === "$" || d === "`") hasVar = true;
      target += d;
    }
    if (op.startsWith("<<") && op !== "<<<") pendingHeredocs.push({ delim: target, strip: op === "<<-", quoted });
    redirects.push({ op, fd, target });
    return j;
  }
}

// ── 단순 명령 정규화 ────────────────────────────────────────────────────────────────────────────────────────
const WRAPPERS = new Set(["timeout", "time", "nice", "nohup", "stdbuf", "command", "builtin", "noglob", "exec"]);
export function normalize(words) {
  let w = [...words];
  let assigned = false;
  for (;;) {
    while (w.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(w[0])) { w.shift(); assigned = true; }
    if (!w.length) break;
    const h = w[0];
    // command -v|-V <이름>은 실행이 아니라 실행 파일 위치 조회(which와 같다, 2026-12-23 출시 오탐: `command -v pg_dump`가 DB 접속 승인)
    if (h === "command" && /^-[vV]$/.test(w[1] ?? "") && w.length > 2) { w = ["which", ...w.slice(2)]; break; }
    if (h === "env") { w.shift(); while (w.length && (/^-/.test(w[0]) || /^[A-Za-z_][A-Za-z0-9_]*=/.test(w[0]))) { if (/^-(u|C|S)$/.test(w[0])) w.shift(); w.shift(); } assigned = true; continue; }
    if (WRAPPERS.has(h)) {
      w.shift();
      if (h === "timeout") { while (w.length && /^-/.test(w[0])) { if (/^-(s|k)$|^--(signal|kill-after)$/.test(w[0])) w.shift(); w.shift(); } if (w.length && /^\d/.test(w[0])) w.shift(); }
      else if (h === "nice") { if (w[0] === "-n") w.splice(0, 2); else if (/^-\d+$/.test(w[0] ?? "")) w.shift(); }
      else { while (w.length && /^-/.test(w[0])) w.shift(); }
      continue;
    }
    if (h === "xargs" && w.length > 1 && !/^-/.test(w[1])) { w.shift(); continue; }
    if (h === "npx") {
      // npx [--yes|-y|--no-install|--no] vercel ... → vercel ...
      let k = 1;
      while (k < w.length && /^-/.test(w[k])) k++;
      if (k < w.length && ["vercel", "prisma", "supabase"].includes(w[k])) { w = w.slice(k); continue; }
    }
    break;
  }
  return { words: w, assigned };
}

// ── 개별 동작 분류 ──────────────────────────────────────────────────────────────────────────────────────────
const D = (decision, reason) => ({ decision, reason });
const NONE = D(null, "");
// 대체 가능한 명령(2026-12-11): 확인 창(ask)을 띄우면 사람이 올 때까지 스레드가 멈춘다(auto 모드에서도 훅의 ask는
// 분류기가 아니라 확인 창으로 간다). 정상 도구로 같은 일을 할 수 있는 명령은 확인 대신 거부하고, 거부 사유에 허용된
// 대체 방법을 적어 에이전트가 바로 다른 방법으로 이어가게 한다. 승인이 실제로 필요한 동작(강제 Push, 보호 경로 쓰기,
// 배포·DB·워크플로 실행 등)은 여기에 넣지 않는다.
const REPLACEABLE = (what, alt) => D("deny", `${what}. 대체: ${alt}`);
const ALT_EDIT = "파일 수정은 Edit 도구, 새 파일은 Write 도구를 쓴다. 읽기는 Read·Grep 도구나 sed -n 'N,Mp'. 묶은 명령은 나눠서 다시 실행한다";

// gh api 인자 해석
export function parseGhApi(args) {
  let method = null;
  let endpoint = null;
  let hasFields = false;
  let hasInput = false;
  const fields = {};
  const takesValue = new Set(["-H", "--header", "-q", "--jq", "-t", "--template", "--cache", "-p", "--preview", "--hostname"]);
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    let m;
    if (a === "-X" || a === "--method") { method = (args[++i] ?? "").toUpperCase(); continue; }
    if ((m = /^-X(.+)$/.exec(a)) || (m = /^--method=(.+)$/.exec(a))) { method = m[1].toUpperCase(); continue; }
    if (a === "-f" || a === "-F" || a === "--field" || a === "--raw-field") { hasFields = true; const kv = args[++i] ?? ""; const e = kv.indexOf("="); if (e > 0) fields[kv.slice(0, e)] = kv.slice(e + 1); continue; }
    if ((m = /^(?:-[fF]|--(?:raw-)?field=)(.+)$/.exec(a))) { hasFields = true; const kv = m[1]; const e = kv.indexOf("="); if (e > 0) fields[kv.slice(0, e)] = kv.slice(e + 1); continue; }
    if (a === "--input") { hasInput = true; i++; continue; }
    if (/^--input=/.test(a)) { hasInput = true; continue; }
    if (takesValue.has(a)) { i++; continue; }
    if (/^-/.test(a)) continue;
    if (endpoint === null) endpoint = a;
  }
  if (!method) method = hasFields || hasInput ? "POST" : "GET";
  let ep = (endpoint ?? "").replace(/^https:\/\/api\.github\.com\//, "").replace(/^\//, "").replace(/[?#].*$/, "");
  return { method, endpoint: ep, fields, hasInput };
}

const OWNER_ONLY_ENDPOINTS = [
  [/(^|\/)pulls\/[^/]+\/merge$/, "PR 병합은 소유자가 한다(자동 병합은 merge-watch.mjs)"],
  [/(^|\/)pulls\/[^/]+\/reviews\/[^/]+\/(events|dismissals)$/, "리뷰 승인·해제는 소유자가 한다"],
  [/^repos\/[^/]+\/[^/]+\/merges$/, "브랜치 직접 병합은 소유자가 한다"],
  [/(^|\/)pending_deployments$|(^|\/)deployment_protection_rule$|\/actions\/runs\/[^/]+\/approve$/, "배포·실행 승인은 소유자가 한다"],
  [/(^|\/)environments(\/|$)/, "Environments 변경은 소유자가 한다"],
  [/(^|\/)rulesets(\/|$)|\/branches\/.+\/protection(\/|$)|(^|\/)protection(\/|$)/, "Ruleset·브랜치 보호 변경은 소유자가 한다"],
  [/(^|\/)secrets(\/|$)/, "시크릿 변경은 소유자가 한다"],
  // 이 저장소의 Actions 변수(repoVariableApi)는 이 목록 앞에서 확인으로 판정한다. 여기 걸리는 것은 그 밖의 변수(조직·다른 저장소·
  // Environments·형식이 다른 요청)다.
  [/(^|\/)variables(\/|$)/, "이 저장소 Actions 변수 외의 변수 변경은 소유자가 한다"],
  [/(^|\/)(collaborators|invitations)(\/|$)/, "협업자 변경은 소유자가 한다"],
  [/\/actions\/permissions(\/|$)|\/actions\/oidc(\/|$)|^repos\/[^/]+\/[^/]+\/(hooks|keys|autolinks|transfer|topics|vulnerability-alerts|automated-security-fixes|private-vulnerability-reporting)(\/|$)/, "저장소 보안 설정 변경은 소유자가 한다"],
  [/^repos\/[^/]+\/[^/]+$/, "저장소 설정 변경·삭제는 소유자가 한다"],
  [/\/git\/refs\/heads\/(vercel|main|production)$/, "vercel·main·production 참조 변경은 소유자가 한다"],
  // 2026-12-17 위임 체계 독립 검증 B2: 필수 상태(merge-guard·verify) 위조, 체크 실행 생성·변경은 사람·워크플로만 한다
  [/(^|\/)(statuses|check-runs|check-suites)(\/|$)/, "커밋 상태·체크 실행은 워크플로가 쓴다(필수 상태 위조 방지)"],
  [/\/actions\/workflows\/(deploy-production|rollback-production)[^/]*\/(dispatches|enable|disable)$/, "Production 배포·롤백 워크플로 실행은 소유자가 한다"],
];
const ASK_ENDPOINTS = [
  [/\/actions\/workflows\/[^/]+\/(dispatches|enable|disable)$|^repos\/[^/]+\/[^/]+\/dispatches$/, "워크플로 실행·설정은 확인이 필요하다"],
  [/\/actions\/(runs|jobs)\/[^/]+\/(rerun|rerun-failed-jobs|cancel|force-cancel)$/, "워크플로 재실행·취소는 확인이 필요하다(배포 워크플로일 수 있음). claude/* CI 실패 재실행은 `mju-run ci-rerun <실행 번호>`로 확인 없이 한다"],
  [/\/ccr\/auto_merge$/, "자동 병합은 merge-watch.mjs enable(적격 검사 포함)로 켠다"],
  [/\/git\/refs(\/|$)/, "원격 참조 만들기·변경은 확인이 필요하다"],
  [/^graphql$/, "GraphQL 변경 요청은 확인이 필요하다"],
];
// 이 저장소에서 확인 없이 하는 일반 PR·이슈 작업(메서드, 경로 접미사)
const ROUTINE_WRITES = [
  ["POST", /^pulls$/],
  ["PATCH", /^pulls\/\d+$/],
  ["POST", /^pulls\/\d+\/requested_reviewers$/],
  ["POST", /^pulls\/\d+\/comments$/],
  ["POST", /^pulls\/\d+\/comments\/\d+\/replies$/],
  ["POST", /^pulls\/\d+\/ccr\/(ready_for_review|convert_to_draft)$/],
  ["POST", /^pulls\/\d+\/ccr\/comments\/\d+\/resolve$/],
  ["POST", /^issues$/],
  ["PATCH", /^issues\/\d+$/],
  ["POST", /^issues\/\d+\/comments$/],
  ["PATCH", /^issues\/comments\/\d+$/],
  ["POST", /^issues\/\d+\/assignees$/],
  ["POST", /^issues\/\d+\/labels$/],
];

// 소유자 지시(2026-12-16): 자동 병합 실행기를 vercel에서 다시 돌리는 요청만 확인 없이 허용한다. 실행기는 vercel의
// 코드로 모든 판정(merge-guard·merge-test·규칙 확인)을 다시 하고, 병합은 필수 검사를 통과한 PR만 한다. 이 저장소·이
// 워크플로 파일·ref vercel이 정확히 일치하고 다른 입력·본문·호스트 지정이 없을 때만이다. 다른 워크플로 실행, Production
// 배포·롤백, 권한 변경 판정은 그대로다(아래 OWNER_ONLY·ASK 목록).
export const AUTO_MERGE_DISPATCH = `repos/${REPO}/actions/workflows/auto-merge.yml/dispatches`;
// 소유자 지시(2026-12-16 "CI 실행, Preview 배포, 자동 병합은 자율 처리"): CI(ci.yml)와 Preview 배포(deploy-preview.yml)도 같은 방식으로
// 허용한다. 워크플로가 스스로 대상을 제한한다(deploy-preview는 ref vercel·소유자 실행만 배포, Preview 전용 토큰·preview 환경).
// 입력은 워크플로에 선언된 값만(ci.yml의 merge-test 입력 pr·head는 자동 병합 실행기 전용이라 받지 않는다). Production 배포·롤백
// 워크플로는 OWNER_ONLY(거부) 그대로이고, 그 밖의 워크플로 실행·재실행은 확인 대상이다.
const refIs = (allowed) => (r) => typeof r === "string" && allowed(r.replace(/^refs\/heads\//, ""));
const isClaudeRef = (b) => /^claude\/[A-Za-z0-9._\/-]+$/.test(b) && !b.includes("..") && !b.endsWith("/") && !b.endsWith(".lock");
export const ROUTINE_DISPATCHES = {
  "auto-merge.yml": { ref: refIs((b) => b === "vercel"), inputs: {} },
  // vercel은 제외: ci.yml의 concurrency(ci-<ref>, cancel-in-progress)가 vercel push CI를 취소하고, 자동 Preview·릴리스 게이트는
  // push CI 성공만 인정해 그 커밋이 막힌다(독립 검증 N1). vercel은 push CI가 이미 돈다.
  "ci.yml": { ref: refIs((b) => isClaudeRef(b)), inputs: {} },
  "deploy-preview.yml": { ref: refIs((b) => b === "vercel"), inputs: { alias: ["true", "false"], csp_mode: ["report-only", "off"] } },
};
function dispatchOk(endpoint, fields) {
  const m = new RegExp(`^repos/${REPO}/actions/workflows/([^/]+)/dispatches$`).exec(endpoint);
  const spec = m && Object.hasOwn(ROUTINE_DISPATCHES, m[1]) ? ROUTINE_DISPATCHES[m[1]] : null;
  if (!spec) return false;
  for (const [k, v] of Object.entries(fields)) {
    if (k === "ref") continue;
    const im = /^inputs\[([a-z_]+)\]$/.exec(k);
    if (!im || !Object.hasOwn(spec.inputs, im[1]) || !spec.inputs[im[1]].includes(String(v))) return false;
  }
  return spec.ref(fields.ref);
}
export function isAutoMergeDispatch(args) { return isRoutineDispatch(args); }
export function isRoutineDispatch(args) {
  const { method, endpoint, fields, hasInput } = parseGhApi(args);
  if (method !== "POST" || hasInput) return false;
  if (args.some((a) => /^--hostname(=|$)/.test(a))) return false;
  // 같은 키를 두 번 준 경우(마지막 값만 남음)는 판정과 실제 요청이 다를 수 있어 받지 않는다
  const keys = []; for (let i = 0; i < args.length; i++) { const a = args[i]; let kv = null; if (["-f", "-F", "--field", "--raw-field"].includes(a)) kv = args[i + 1] ?? ""; else { const mm = /^(?:-[fF]|--(?:raw-)?field=)(.+)$/.exec(a); if (mm) kv = mm[1]; } if (kv !== null) keys.push(kv.slice(0, kv.indexOf("="))); }
  if (new Set(keys).size !== keys.length) return false;
  return dispatchOk(endpoint, fields);
}

export function classifyGhApi(args) {
  const { method, endpoint, fields } = parseGhApi(args);
  if (!endpoint) return NONE;
  if (method === "GET" || method === "HEAD") {
    if (/^graphql$/.test(endpoint)) return NONE;
    return D("allow", "GitHub 조회(GET)");
  }
  if (endpoint.includes("$")) return D("ask", "대상 경로를 알 수 없는 GitHub 쓰기 요청");
  const variable = repoVariableApi(args);
  if (variable) return variable;
  for (const [re, why] of OWNER_ONLY_ENDPOINTS) if (re.test(endpoint)) return D("deny", why);
  // 검증·보안·결정 기록(PR 댓글)을 지우면 이견이 사라진다(위임 체계 독립 검증 B2). 고칠 일은 새 댓글로 한다.
  if (method === "DELETE" && /(^|\/)(issues|pulls)\/comments\/[^/]+$|(^|\/)comments\/[^/]+$/.test(endpoint)) return D("deny", "PR·이슈 댓글(검증·결정 기록)은 지우지 않는다. 바로잡을 내용은 새 댓글로 남긴다");
  if (/(^|\/)pulls\/[^/]+\/reviews$/.test(endpoint) && /^approve$/i.test(fields.event ?? "")) return D("deny", "리뷰 승인은 소유자가 한다");
  if (isRoutineDispatch(args)) return D("allow", "정책상 자율 처리하는 워크플로 실행(자동 병합 실행기·CI·Preview 배포)");
  for (const [re, why] of ASK_ENDPOINTS) if (re.test(endpoint)) return D("ask", why);
  const prefix = `repos/${REPO}/`;
  if (endpoint.toLowerCase().startsWith(prefix.toLowerCase())) {
    const rest = endpoint.slice(prefix.length);
    if (ROUTINE_WRITES.some(([m, re]) => m === method && re.test(rest))) {
      if (rest === "pulls" && fields.base !== undefined && fields.base !== "vercel") return NONE; // PR 대상은 vercel만
      return D("allow", "이 저장소의 일반 PR·이슈 작업");
    }
  }
  return NONE;
}

// ── 이 저장소의 Actions 변수: 소유자가 확인 창에서 허용하면 실행(2026-12-23 소유자 지시) ─────────────────────────────────────
// 전에는 시크릿과 함께 무조건 거부였다. 소유자가 직접 허용해도 실행할 수 없어서, 이 저장소의 Actions 변수 하나를 만들기·바꾸기·지우는
// 요청만 확인(ask)으로 바꾼다. 확인 창에서 무엇이 바뀌는지 보이도록 변수 이름·값이 명령에 그대로 있어야 한다(파일 입력·`@파일`·
// 같은 키 반복·다른 호스트·조직·Environments·다른 저장소·여러 변수 한꺼번에는 거부). 시크릿은 그대로 거부다. 자동 허용은 없다.
// 클라우드 세션은 중개자가 사람의 Allow를 받지 못하므로 hookResponse가 이 확인을 거부+안내로 바꾼다(brokerOnly).
const VAR_NAME = /^(?!GITHUB_)[A-Za-z_][A-Za-z0-9_]*$/i;
const VAR_DENY = (why) => D("deny", `${why}. 이 저장소 Actions 변수는 한 번에 하나, 이름·값을 명령에 적으면 확인 창으로 묻는다: \`gh variable set <이름> --body <값> --repo ${REPO}\` 또는 \`gh api -X POST repos/${REPO}/actions/variables -f name=<이름> -f value=<값>\`(바꾸기 PATCH …/variables/<이름> -f value=<값>, 지우기 DELETE …/variables/<이름>). 조회는 \`gh api repos/${REPO}/actions/variables\``);
// 값이 셸 확장이면 확인 창에는 `$이름`만 보이고 실제로는 환경 변수·명령 출력(비밀값일 수 있음)이 공개 저장소의 변수에 실린다
const SHELL_VALUE = /[$`]/;
const SHELL_VALUE_WHY = "값에 `$`·백틱(변수·명령 치환)이 있으면 실제 값이 확인 창에 보이지 않는다. 값을 글자 그대로 적는다";
const varAsk = (action, name, value) => D("ask", `저장소 Actions 변수 ${action}: ${name}${value === undefined ? "" : `=${String(value).slice(0, 120)}`} (${REPO}). 소유자가 확인 창에서 허용하면 실행한다. 시크릿 변경은 계속 거부`);
function fieldKeys(args) {
  const keys = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    let kv = null;
    if (["-f", "-F", "--field", "--raw-field"].includes(a)) kv = args[i + 1] ?? "";
    else { const mm = /^(?:-[fF]|--(?:raw-)?field=)(.+)$/.exec(a); if (mm) kv = mm[1]; }
    if (kv !== null) keys.push(kv.indexOf("=") > 0 ? kv.slice(0, kv.indexOf("=")) : kv);
  }
  return keys;
}
/** gh api 인자가 이 저장소 Actions 변수 요청이면 판정(ask|deny), 아니면 null(순수). */
export function repoVariableApi(args) {
  const { method, endpoint, fields, hasInput } = parseGhApi(args);
  const m = new RegExp(`^repos/${REPO}/actions/variables(?:/([^/]+))?$`, "i").exec(endpoint);
  if (!m) return null;
  if (method === "GET" || method === "HEAD") return null;
  if (hasInput || args.some((a) => /^--hostname(=|$)/.test(a))) return VAR_DENY("파일 입력(--input)·다른 호스트로는 변수를 바꾸지 않는다(확인 창에 값이 보이지 않는다)");
  const keys = fieldKeys(args);
  if (new Set(keys).size !== keys.length) return VAR_DENY("같은 필드를 두 번 준 요청은 판정과 실제 요청이 다를 수 있다");
  if (Object.values(fields).some((v) => /^@/.test(String(v)))) return VAR_DENY("`@파일` 값은 확인 창에 보이지 않는다");
  if (Object.values(fields).some((v) => SHELL_VALUE.test(String(v)))) return VAR_DENY(SHELL_VALUE_WHY);
  const name = m[1];
  if (!name && method === "POST") {
    if (keys.length !== 2 || !keys.includes("name") || !keys.includes("value") || !VAR_NAME.test(fields.name ?? "")) return VAR_DENY("변수 만들기는 name·value 두 필드만 받는다");
    return varAsk("만들기", fields.name, fields.value);
  }
  if (name && VAR_NAME.test(name) && method === "PATCH") {
    if (keys.length !== 1 || keys[0] !== "value") return VAR_DENY("변수 바꾸기는 value 한 필드만 받는다(이름 바꾸기는 소유자가 한다)");
    return varAsk("바꾸기", name, fields.value);
  }
  if (name && VAR_NAME.test(name) && method === "DELETE") {
    if (keys.length) return VAR_DENY("변수 지우기에는 필드를 주지 않는다");
    return varAsk("지우기", name);
  }
  return VAR_DENY("알 수 없는 변수 요청");
}
/** `gh variable …` 판정(순수). set·delete 한 개, 이 저장소 지정만 확인. */
export function classifyGhVariable(rest) {
  const action = rest[0];
  if (action !== "set" && action !== "delete" && action !== "remove") return VAR_DENY(`gh variable ${action ?? ""}는 받지 않는다`);
  let repo = null, body, bad = null;
  const names = [];
  for (let i = 1; i < rest.length; i++) {
    const a = rest[i];
    let mm;
    if (a === "-R" || a === "--repo") { if (repo !== null) bad = "--repo 반복"; repo = rest[++i] ?? ""; continue; }
    if ((mm = /^--repo=(.*)$/.exec(a))) { if (repo !== null) bad = "--repo 반복"; repo = mm[1]; continue; }
    if (a === "-b" || a === "--body") { if (body !== undefined) bad = "--body 반복"; body = rest[++i] ?? ""; continue; }
    if ((mm = /^--body=(.*)$/.exec(a))) { if (body !== undefined) bad = "--body 반복"; body = mm[1]; continue; }
    if (/^-/.test(a)) { bad = `옵션 ${a}(조직·Environments·파일 입력 등)`; continue; }
    names.push(a);
  }
  if (bad) return VAR_DENY(`gh variable: ${bad}는 받지 않는다`);
  if (repo === null || repo.toLowerCase() !== REPO.toLowerCase()) return VAR_DENY(`gh variable은 --repo ${REPO}를 적어야 한다(대상 저장소가 확인 창에 보이게)`);
  if (names.length !== 1 || !VAR_NAME.test(names[0])) return VAR_DENY("변수 이름 하나만 받는다");
  if (action === "set") {
    if (body === undefined) return VAR_DENY("값은 --body로 적어야 한다(표준 입력은 확인 창에 보이지 않는다)");
    if (SHELL_VALUE.test(body)) return VAR_DENY(SHELL_VALUE_WHY);
    return varAsk("설정", names[0], body);
  }
  if (body !== undefined) return VAR_DENY("지우기에는 --body를 주지 않는다");
  return varAsk("지우기", names[0]);
}

export function classifyGh(args) {
  const sub = args[0];
  const rest = args.slice(1);
  if (sub === "api") return classifyGhApi(rest);
  if (sub === "secret") return D("deny", "시크릿은 소유자가 관리한다");
  if (sub === "variable") return classifyGhVariable(rest);
  if (sub === "auth" && rest[0] === "token") return D("deny", "토큰 출력은 시크릿 접근이다");
  // gh auth status -t·--show-token(축약 포함)은 토큰을 화면에 출력한다(2026-12-12).
  if (sub === "auth" && rest[0] === "status" && rest.slice(1).some((x) => /^-[A-Za-z]*t/.test(x) && !x.startsWith("--") || /^--sh/.test(x))) return D("deny", "gh auth status -t는 토큰을 출력한다(시크릿 접근). 대체: 옵션 없는 gh auth status");
  if (sub === "auth" && ["login", "logout", "refresh", "setup-git", "switch"].includes(rest[0])) return D("ask", "인증 변경은 확인이 필요하다");
  if (sub === "pr" && ["merge", "review"].includes(rest[0])) return D("deny", "PR 병합·리뷰 승인은 소유자가 한다");
  if (sub === "workflow" && rest[0] === "run") {
    const wf = rest.find((x, i) => i > 0 && !/^-/.test(x)) ?? "";
    if (/^(deploy-production|rollback-production)/.test(wf.replace(/^.*\//, ""))) return D("deny", "Production 배포·롤백 워크플로 실행은 소유자가 한다");
    return D("ask", "워크플로 실행은 확인이 필요하다");
  }
  if (sub === "workflow" && ["enable", "disable"].includes(rest[0])) return D("ask", "워크플로 설정 변경은 확인이 필요하다");
  if (sub === "run" && ["rerun", "cancel", "delete"].includes(rest[0])) return D("ask", "워크플로 재실행·취소는 확인이 필요하다");
  if (sub === "repo" && ["delete", "edit", "rename", "archive", "unarchive", "deploy-key"].includes(rest[0])) return D("deny", "저장소 설정 변경은 소유자가 한다");
  if (sub === "ruleset" && rest[0] && !["list", "view", "check"].includes(rest[0])) return D("deny", "Ruleset 변경은 소유자가 한다");
  if (sub === "release" && ["create", "delete", "edit", "upload"].includes(rest[0])) return D("ask", "릴리스 변경은 확인이 필요하다");
  return NONE;
}

// PATH 앞의 가짜·다른 git 대신 시스템 git을 쓴다(판정 조회 전용).
const GIT_BIN = ["/usr/bin/git", "/usr/local/bin/git"].find((p) => existsSync(p)) ?? "git";
function currentBranch(cwd) {
  if (!cwd) return null;
  try {
    // 훅 입력의 cwd에서 현재 브랜치를 읽는다(읽기 전용).
    // 가드 훅은 격리 밖에서 돈다: 저장소 설정이 명령을 실행하게 하는 fsmonitor는 끈다(rev-parse는 훅을 실행하지 않는다)
    return execFileSync(GIT_BIN, ["-c", "core.fsmonitor=false", "rev-parse", "--abbrev-ref", "HEAD"], { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 3000 }).trim();
  } catch { return null; }
}

// git은 긴 옵션의 모호하지 않은 앞부분(예: --delet, --mirr)도 받는다. 앞부분이 3글자 이상이면 그 옵션으로 본다.
const longOpt = (a, names) => {
  const n = a.slice(2).split("=")[0];
  return n.length >= 3 && names.some((o) => o.startsWith(n));
};
// Push 대상 이름을 원격 브랜치 이름으로 바꾼다. git은 `heads/vercel`도 refs/heads/vercel로 해석한다(실측).
// 브랜치가 아닌 참조(refs/tags/..., tags/..., refs/<기타>)는 null.
export function pushDestBranch(dst) {
  let d = dst.replace(/^refs\/heads\//, "");
  if (d.startsWith("heads/")) d = d.slice("heads/".length);
  if (/^(refs|tags)\//.test(d)) return null;
  return d;
}

export function classifyGitPush(args, ctx = {}) {
  let force = false, del = false, mirror = false, dry = false;
  const pos = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === "--") { pos.push(...args.slice(i + 1)); break; }
    if (/^--force(-with-lease|-if-includes)?(=|$)/.test(a) || longOpt(a, ["force", "force-with-lease", "force-if-includes"])) { force = true; continue; }
    if (a === "--delete" || longOpt(a, ["delete"])) { del = true; continue; }
    if (["--mirror", "--all", "--branches", "--prune", "--tags", "--follow-tags"].includes(a) || longOpt(a, ["mirror", "all", "branches", "prune", "tags", "follow-tags"])) { mirror = true; continue; }
    if (a === "-n" || a === "--dry-run") { dry = true; continue; }
    if (/^(-o|--push-option|--repo|--receive-pack|--exec)$/.test(a)) { i++; continue; }
    if (/^--/.test(a)) continue;
    if (/^-[A-Za-z]+$/.test(a)) { if (a.includes("f")) force = true; if (a.includes("d")) del = true; if (a.includes("n")) dry = true; continue; }
    pos.push(a);
  }
  if (dry) return D("allow", "git push --dry-run(실제 전송 없음)");
  if (force) return D("ask", "강제 Push는 승인이 필요하다");
  if (del) return D("ask", "원격 브랜치 삭제는 승인이 필요하다");
  if (mirror) return D("ask", "--mirror/--all/--prune/--tags Push는 확인이 필요하다");
  const [remote, ...refspecs] = pos;
  const dsts = [];
  // refspec이 없으면 대상은 upstream 설정에 따라 달라진다(예: origin/vercel을 추적하는 작업 브랜치). 판단하지 않는다.
  if (!refspecs.length) return NONE;
  for (const r of refspecs) {
    if (r.startsWith("+")) return D("ask", "강제 Push(+refspec)는 승인이 필요하다");
    if (r.includes("$")) return NONE;
    const colon = r.indexOf(":");
    let dst = colon >= 0 ? r.slice(colon + 1) : r;
    if (colon >= 0 && dst === "") return D("ask", "원격 브랜치 삭제는 승인이 필요하다");
    if (colon === 0) return D("ask", "원격 브랜치 삭제는 승인이 필요하다");
    if (dst === "HEAD" || dst === "@" || (colon < 0 && (r === "HEAD" || r === "@"))) { const b = ctx.branch !== undefined ? ctx.branch : currentBranch(ctx.cwd); if (!b) return NONE; dst = b; }
    const branch = pushDestBranch(dst);
    if (branch === null) return D("ask", "태그·브랜치 밖 참조 Push는 확인이 필요하다");
    dsts.push(branch);
  }
  if (dsts.some((d) => PROTECTED_BRANCHES.has(d))) return D("deny", "vercel·main에는 직접 Push하지 않는다(PR로만)");
  if (remote === "origin" && dsts.length && dsts.every((d) => /^claude\/[A-Za-z0-9._\/-]+$/.test(d))) return D("allow", "작업 브랜치(claude/*) Push");
  return NONE;
}

const VERCEL_VALUE_FLAGS = new Set(["--token", "-t", "--scope", "-S", "--cwd", "--team", "-T", "--local-config", "-A", "--global-config", "-Q", "--target", "--env", "-e", "--build-env", "-b", "--meta", "-m", "--regions", "--archive"]);
export function classifyVercel(args) {
  const pos = [];
  let prod = false;
  let request = false;
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === "--prod" || a === "--production") { prod = true; continue; }
    if (a === "--target") { if ((args[i + 1] ?? "") === "production") prod = true; i++; continue; }
    if (/^--target=production$/.test(a)) { prod = true; continue; }
    if (/^(-X|--request|--method|-d|--data|--data-raw|--data-binary|--json)$/.test(a) || /^(-X|--request=|--method=|--data)/.test(a) && a.length > 2) { request = true; if (!a.includes("=")) i++; continue; }
    if (VERCEL_VALUE_FLAGS.has(a)) { i++; continue; }
    if (/^-/.test(a)) continue;
    pos.push(a);
  }
  const [sub = "deploy", sub2] = pos;
  const KNOWN = new Set(["deploy", "ls", "list", "inspect", "logs", "whoami", "env", "pull", "promote", "rollback", "redeploy", "alias", "aliases", "domains", "dns", "certs", "remove", "rm", "project", "projects", "teams", "switch", "integration", "git", "link", "login", "logout", "curl", "api", "help", "secrets", "target", "build", "dev", "init", "bisect", "telemetry", "blob", "cache"]);
  const s = KNOWN.has(sub) ? sub : "deploy"; // 첫 위치 인자가 하위 명령이 아니면 경로(deploy)
  if (s === "deploy" || s === "build") return prod ? D("ask", "Production 배포는 승인이 필요하다") : NONE;
  if (s === "promote" || s === "rollback" || s === "redeploy") return D("ask", "배포 승격·롤백·재배포는 승인이 필요하다");
  if (s === "pull") return D("deny", "vercel pull은 환경 변수(시크릿)를 파일로 내려받는다");
  if (s === "secrets") return D("deny", "시크릿은 소유자가 관리한다");
  if (s === "env") {
    if (sub2 === "pull") return D("deny", "vercel env pull은 시크릿 반출이다");
    if (sub2 === "ls" || sub2 === "list") return D("allow", "환경 변수 이름 조회");
    return D("ask", "환경 변수 변경은 승인이 필요하다");
  }
  if (["ls", "list", "inspect", "logs", "whoami", "help", "telemetry"].includes(s)) return D("allow", "Vercel 조회");
  if (s === "curl" || s === "api") return request ? D("ask", "Vercel 쓰기 요청은 확인이 필요하다") : D("allow", "Vercel 조회(GET)");
  if (["alias", "aliases", "domains", "dns", "certs", "project", "projects", "teams"].includes(s)) return sub2 === "ls" || sub2 === "list" || sub2 === "inspect" ? D("allow", "Vercel 조회") : D("ask", "Vercel 설정 변경은 확인이 필요하다");
  if (["remove", "rm", "integration", "git"].includes(s)) return D("ask", "Vercel 설정·배포 변경은 확인이 필요하다");
  return NONE;
}

export function classifyPrisma(args) {
  const pos = args.filter((a) => !/^-/.test(a));
  const [a, b] = pos;
  if (a === "migrate" && ["deploy", "resolve", "reset", "dev"].includes(b)) return D("ask", "마이그레이션 적용·해결·초기화는 승인 절차를 따른다");
  if (a === "db" && ["push", "execute", "seed", "pull"].includes(b)) return D("ask", "DB 직접 변경·조회는 승인 절차를 따른다");
  if (a === "generate" || a === "validate" || a === "format" || a === "version") return D("allow", "Prisma 로컬 작업(DB 접근 없음)");
  return NONE;
}

// node <스크립트> 와 npm run <스크립트>
// 판정 대상 운영 스크립트(경로 표기와 무관하게: 역슬래시, ./, 절대 경로 접미사). 아니면 null.
const KNOWN_SCRIPTS = ["scripts/deployments/deploy.mjs", "scripts/deployments/rollback.mjs", "scripts/db/approved-operation.mjs", "scripts/deployments/record.mjs"];
export const PKG_MANAGERS = new Set(["npm", "pnpm", "yarn", "bun", "npx", "pnpx", "bunx"]);
export function knownScript(p) {
  const s = posix.normalize(String(p).replace(/\\/g, "/")).replace(/^\.\//, "");
  return KNOWN_SCRIPTS.find((k) => s === k || s.endsWith(`/${k}`)) ?? null;
}
export function classifyScript(script, args) {
  const s = knownScript(script) ?? script.replace(/^\.\//, "");
  const has = (f) => args.includes(f);
  // production 인자 위치·--prod·--target production 어느 형태든 Production으로 본다(위임 체계 독립 검증 B2)
  // --dry-run: 계획만 출력하고 Vercel·DB를 부르기 전에 끝난다(deploy.mjs 89행, 2026-12-23 출시 오탐). 알 수 없는 옵션이 있으면 스크립트가 거부한다.
  if (s === "scripts/deployments/deploy.mjs") return !has("--dry-run") && args.some((a, i) => a === "production" || /^--prod(uction)?$/.test(a) || /^--target=production$/.test(a) || (a === "--target" && args[i + 1] === "production")) ? D("ask", "Production 배포는 승인이 필요하다") : NONE;
  if (s === "scripts/deployments/rollback.mjs") return has("--dry-run") ? D("allow", "롤백 dry-run(조회만)") : D("ask", "Production 롤백은 승인이 필요하다");
  if (s === "scripts/db/approved-operation.mjs") {
    // 검증된 읽기 전용 상태 조회와 같은 형태면 확인 대신 검증 경로(mju-run prod-status)로 안내한다. 그 밖은 모두 승인.
    const st = prodStatusOf(args[0] === "--" ? args.slice(1) : args);
    return st ? REPLACEABLE("운영 DB 실행기를 직접 부르는 상태 조회는 확인 창이 된다", `검증된 읽기 전용 조회 \`mju-run prod-status ${st.name} --approval-reference ${st.ref}\`(실행기·스크립트가 검토된 커밋과 같은지 확인한 뒤 같은 명령을 실행)`) : D("ask", "운영 DB 작업은 승인이 필요하다");
  }
  // 로컬 테스트 DB 실행기 안의 DB 클라이언트: 허용 형태(로컬 서버만, 위험 SQL 없음) 밖이면 단독 psql과 같이 확인(독립 검증 N5).
  if (s === "scripts/db/local-test-db.mjs" && args[0] === "run") {
    const k = args.indexOf("--");
    const inner = k < 0 ? null : args[k + 1];
    if (inner && DB_CLIENTS.has(inner.split("/").pop())) return inner === "psql" && psqlLocalOk(args.slice(k + 2)) ? NONE : D("ask", "로컬 테스트 DB 밖으로 접속할 수 있는 DB 클라이언트 실행은 확인이 필요하다");
  }
  if (s === "scripts/deployments/record.mjs") return D("ask", "배포 이력 기록은 운영 DB 쓰기다");
  if (s === ".github/tools/setup/delivery-setup.mjs") {
    if (args.some((a) => ["--apply", "first-preview", "restore"].includes(a))) return D("deny", "GitHub 보호 설정 적용은 소유자 터미널에서 한다");
    return D("allow", "설정 스크립트 dry-run(조회만)");
  }
  if (s === "scripts/ci/dependabot-cleanup.mjs") return has("--apply") ? D("ask", "Dependabot PR 닫기는 확인이 필요하다") : D("allow", "dry-run");
  // Preview 분리 설정 도구(소유자 PC): 인자 없는 점검만 읽기 전용이다. 적용·토큰 교체·마무리는 GitHub·Vercel 설정을 바꾼다.
  if (s === ".github/tools/setup/preview-isolation-setup.mjs") {
    if (args.length === 0) return D("allow", "Preview 분리 설정 점검(dry-run, 변경 없음)");
    return D("ask", "Preview 분리 설정 적용(GitHub·Vercel 설정 변경)은 소유자 승인이 필요하다");
  }
  return NONE;
}
const NPM_SCRIPTS = { "operations:production": "scripts/db/approved-operation.mjs", "deployments:record": "scripts/deployments/record.mjs" };
// 검증된 읽기 전용 Production 상태 조회(2026-12-23 출시 오탐: release-stage5.mjs status가 매번 확인 창). 운영 DB 실행기
// (approved-operation.mjs, 운영 자격 증명을 읽는다)를 여기 적은 스크립트·인자 하나로만 부른다. 실행은 `mju-run prod-status <이름>`만 하고,
// 실행기가 실행 직전에 실행기·스크립트와 그 저장소 안 import 전부가 검토된 커밋(origin/production·origin/vercel)과 같은지 확인한다.
// 스크립트는 읽기 전용 트랜잭션(BEGIN READ ONLY)만 쓰고 status 인자로는 쓰기를 거부한다. 목록의 파일은 소유자 병합 경로다(delegation.mjs).
export const PROD_STATUS = Object.freeze({ "release-stage5": Object.freeze({ script: "scripts/operations/release-stage5.mjs", args: Object.freeze(["status"]) }) });
export const PROD_LAUNCHER = "scripts/db/approved-operation.mjs";
const APPROVAL_REF = /^[A-Za-z0-9][A-Za-z0-9_.:/-]{2,159}$/;
// 실행기 인자(--confirm-production --approval-reference REF -- <스크립트> <인자…>)가 PROD_STATUS 하나와 정확히 같으면 { name, ref }
export function prodStatusOf(a) {
  if (a.length < 5 || a[0] !== "--confirm-production" || a[1] !== "--approval-reference" || !APPROVAL_REF.test(a[2] ?? "") || /STANDING/i.test(a[2]) || a[3] !== "--") return null;
  const script = String(a[4]).replace(/\\/g, "/").replace(/^\.\//, "");
  for (const [name, op] of Object.entries(PROD_STATUS)) if (op.script === script && a.length === 5 + op.args.length && op.args.every((x, k) => a[5 + k] === x)) return { name, ref: a[2] };
  return null;
}

// ── 쓰기 대상·읽기 대상 경로 ─────────────────────────────────────────────────────────────────────────────────
// 허용 규칙(cp·mv·echo 리다이렉션 등)으로 쓰기가 열려 있어도, 확인이 필요한 경로(Edit 규칙의 ask와 같은 곳)와
// 정책 파일에 쓰는 명령은 가드가 ask·deny로 되돌린다. 셸 쓰기는 Edit 규칙을 거치지 않기 때문이다.
const POLICY_PATHS = [/^\/etc\/claude-code(\/|$)/, /^\/opt\/mju(\/|$)/, /(^|\/)mju-guard(\/|$)/i, /^\/etc\/mju(\/|$)/, /^\/run\/mju(\/|$)/];
const AUDIT_PATH_RE = /(^|[\\/])mju-guard([\\/]|$)/i;
const AUDIT_READERS = new Set(["cat", "head", "tail", "wc", "ls", "grep", "rg", "jq", "less", "stat", "du", "find", "sort", "uniq", "cut", "diff", "sha256sum", "mju-run",
  // PowerShell 읽기 cmdlet(해석하지 못한 명령의 위험 신호 검사에서 감사 폴더 목록 조회를 "변경"으로 오인하던 실제 사례, 2026-12-23)
  "get-childitem", "gci", "dir", "get-item", "gi", "get-content", "gc", "type", "select-string", "sls", "test-path", "get-filehash", "sort-object", "select-object", "measure-object", "format-table", "format-list"]);
const PROTECTED_PATHS = [
  [/(^|\/)\.github\/workflows(\/|$)/, "워크플로"],
  [/(^|\/)\.claude(\/|$)/, "Claude 설정"],
  [/(^|\/)\.git(\/|$)/, "Git 내부(훅·설정)"],
  [/(^|\/)prisma\/migrations(\/|$)/, "마이그레이션"],
  [/(^|\/)\.env(\.(?!example$)[^/]*)?$/, "환경 변수 파일"],
];
const GLOB = /[*?[{]/;
// 와일드카드 쓰기·삭제(임시 파일 정리 `rm -f tmp/*.log` 등)는 `*` 글자가 아니라 실제 대상으로 판정한다(2026-12-16, YachtLab 비교
// "단어가 아니라 동작과 대상"): bash 규칙(점 파일 제외)으로 지금 펼친 대상 하나하나와 그 실제 경로(링크를 따라간 곳), 그리고 패턴
// 글자 자체가 정책·보호 경로가 아니면 판정하지 않는다(NONE: 권한 규칙·auto 분류기가 정함, 자동 허용이 아님). 중괄호, 작업 폴더를
// 모를 때, 대상이 200개를 넘으면 기존대로 확인한다. 펼친 대상이 없으면 bash가 패턴 글자를 그대로 넘기므로 글자로 판정한다.
const GLOB_WRITE_MAX = 200;
function classifyGlobWrite(target, cwd) {
  const ask = D("ask", "와일드카드 대상 쓰기는 확인이 필요하다");
  if (target.includes("{") || (!cwd && !target.startsWith("/"))) return ask;
  const literal = classifyWriteTarget(target.replace(/[*?[\]\\]/g, ""), cwd, true);
  if (literal.decision === "deny" || literal.decision === "ask") return literal;
  if ([...POLICY_PATHS, ...PROTECTED_PATHS.map(([re]) => re)].some((re) => re.test(target))) return ask;
  let hits;
  try { hits = expandGlob(target, cwd); } catch { return ask; }
  if (!hits) return NONE;
  if (hits.length > GLOB_WRITE_MAX) return ask;
  for (const h of hits) {
    const abs = posix.normalize(h.startsWith("/") ? h : posix.join(cwd, h));
    let real = abs;
    try { real = realpathSync(nativePath(abs)).split(nodePath.sep).join("/"); } catch { /* 없음: 글자로 판정 */ }
    for (const p of new Set([abs, real])) {
      const r = classifyWriteTarget(p, cwd, true);
      if (r.decision === "deny" || r.decision === "ask") return D(r.decision, `${r.reason} (와일드카드가 ${h} 를 가리킴)`);
    }
    // 보호 경로의 조상(`rm -rf pris*`, 저장소 루트의 `rm -rf *`)도 확인한다(#96 독립 재검증 비차단: `prisma/*`는 ask인데 조상은 무판정이었다).
    if (isAncestorOfProtected(nativePath(real))) return D("ask", `보호 경로를 담은 폴더 쓰기는 확인이 필요하다 (와일드카드가 ${h} 를 가리킴)`);
  }
  return NONE;
}
export function classifyWriteTarget(target, cwd, literal = false) {
  if (!target || target === "/dev/null" || /^\/dev\/(stdout|stderr|fd\/\d+)$/.test(target)) return NONE;
  if (target.includes("$") || target.startsWith("~")) {
    // 변수·홈 경로는 펼친 값을 알 수 없다: 보호 경로 이름이 보이면 확인한다.
    const bare = target.replace(/^~/, "");
    if (POLICY_PATHS.some((re) => re.test(bare)) || PROTECTED_PATHS.some(([re]) => re.test(bare))) return D("ask", "보호 경로일 수 있는 쓰기는 확인이 필요하다");
    return NONE;
  }
  const abs = posix.normalize(cwd && !target.startsWith("/") ? posix.join(cwd, target) : target);
  const rel = posix.normalize(target);
  if (!literal && GLOB.test(target)) return classifyGlobWrite(target, cwd);
  if (isNewMigrationDir(nodePath.resolve(nativePath(cwd || process.cwd()), nativePath(target)))) return NONE;
  if (POLICY_PATHS.some((re) => re.test(abs) || re.test(rel))) return D("deny", "관리 설정·권한 가드는 바꾸지 않는다");
  for (const [re, what] of PROTECTED_PATHS) if (re.test(abs) || re.test(rel)) return D("ask", `${what} 파일 쓰기는 확인이 필요하다`);
  return NONE;
}

// 와일드카드·중괄호로 .env 비밀 파일을 가리키는 읽기(이름이 그대로 적힌 경우는 Read deny 규칙이 막는다).
const SECRET_NAMES = [".env", ".env.local", ".env.development.local", ".env.production", ".env.production.local", ".env.operations-x"];
function braceExpand(w, depth = 0) {
  const m = /\{([^{}]*)\}/.exec(w);
  if (!m || depth > 4 || !m[1].includes(",")) return [w];
  return m[1].split(",").flatMap((alt) => braceExpand(w.slice(0, m.index) + alt + w.slice(m.index + m[0].length), depth + 1));
}
function globToRegex(g) {
  let re = "";
  for (let i = 0; i < g.length; i++) {
    const c = g[i];
    if (c === "*") re += "[^/]*";
    else if (c === "?") re += "[^/]";
    else if (c === "[") { const k = g.indexOf("]", i + 2); if (k < 0) { re += "\\["; continue; } re += "[" + g.slice(i + 1, k).replace(/^!/, "^").replace(/\\/g, "\\\\") + "]"; i = k; }
    else re += c.replace(/[.+^${}()|\\]/g, "\\$&");
  }
  return new RegExp(`^${re}$`);
}
export function globMayReadSecret(word) {
  if (!GLOB.test(word)) return false;
  return braceExpand(word).some((w) => {
    const base = w.replace(/\/+$/, "").replace(/^.*\//, "");
    if (!GLOB.test(base)) return SECRET_NAMES.includes(base);
    if (!base.startsWith(".") && !base.startsWith("[") && !base.startsWith("?")) return false; // 셸 glob은 점 파일을 *로 잡지 않는다
    try { const re = globToRegex(base); return SECRET_NAMES.some((n) => re.test(n)); } catch { return true; }
  });
}
// 파일 내용을 읽거나 옮기는 명령(첫 위치 인자가 패턴·스크립트·필터인 명령은 그것을 뺀다)
const READERS = new Set(["cat", "head", "tail", "sort", "uniq", "cut", "nl", "column", "comm", "cmp", "diff", "less", "more", "strings", "od", "xxd", "hexdump", "base64", "cp", "mv", "ln", "grep", "egrep", "fgrep", "rg", "sed", "jq", "awk"]);
const PATTERN_FIRST = new Set(["grep", "egrep", "fgrep", "rg", "sed", "jq", "awk"]);

// sed 스크립트가 출력·주소·치환만 쓰는지(e·w·r 명령과 s///e·s///w 플래그 없음). 판단이 어려우면 false.
export function isSafeSedScript(s) {
  let i = 0;
  const n = s.length;
  const delimited = (d) => {
    while (i < n) { if (s[i] === "\\") { i += 2; continue; } if (s[i] === "\n") return false; if (s[i] === d) { i++; return true; } i++; }
    return false;
  };
  const addr = () => {
    if (/\d/.test(s[i] ?? "")) { while (/[\d~]/.test(s[i] ?? "")) i++; return true; }
    if (s[i] === "$") { i++; return true; }
    if (s[i] === "/" || s[i] === "\\") { const d = s[i] === "/" ? "/" : s[i + 1]; if (!d || d === "\n") return null; i += s[i] === "/" ? 1 : 2; if (!delimited(d)) return null; while (/[IM]/.test(s[i] ?? "")) i++; return true; }
    return false;
  };
  const sp = () => { while (s[i] === " " || s[i] === "\t") i++; };
  for (;;) {
    while (i < n && /[\s;]/.test(s[i])) i++;
    if (i >= n) return true;
    if (s[i] === "}") { i++; continue; }
    const a1 = addr();
    if (a1 === null) return false;
    if (a1) {
      sp();
      if (s[i] === ",") { i++; sp(); if (s[i] === "+" || s[i] === "~") { i++; while (/\d/.test(s[i] ?? "")) i++; } else if (addr() !== true) return false; }
    }
    sp();
    if (s[i] === "!") { i++; sp(); }
    const c = s[i++];
    if (c === undefined) return false;
    if (c === "{") continue;
    if ("pPdDnNgGhHxzF=".includes(c)) continue;
    if (c === "q" || c === "Q" || c === "l") { sp(); while (/\d/.test(s[i] ?? "")) i++; continue; }
    if (c === "s" || c === "y") {
      const d = s[i++];
      if (!d || d === "\\" || d === "\n" || d === " ") return false;
      if (!delimited(d) || !delimited(d)) return false;
      if (c === "s") while (i < n && /[gpiImM0-9]/.test(s[i])) i++;
      continue;
    }
    return false; // a·i·c·r·R·w·W·e·b·t·:·# 등은 확인
  }
}
export function classifySed(args) {
  const scripts = [];
  const files = [];
  let inPlace = false, scriptFile = false, sandbox = false;
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === "--") { files.push(...args.slice(i + 1)); break; }
    if (a.startsWith("--")) {
      const name = a.slice(2).split("=")[0];
      const val = a.includes("=") ? a.slice(a.indexOf("=") + 1) : undefined;
      if ("in-place".startsWith(name) && name.length >= 2) inPlace = true;
      else if ("expression".startsWith(name) && name.length >= 2) scripts.push(val ?? args[++i] ?? "");
      else if ("file".startsWith(name) && name.length >= 2) scriptFile = true;
      else if (name === "sandbox") sandbox = true;
      else if ("line-length".startsWith(name) && name.length >= 2 && val === undefined) i++;
      continue;
    }
    if (a.startsWith("-") && a.length > 1) {
      for (let k = 1; k < a.length; k++) {
        const c = a[k];
        if (c === "i") { inPlace = true; break; }
        if (c === "e") { scripts.push(k + 1 < a.length ? a.slice(k + 1) : args[++i] ?? ""); break; }
        if (c === "f") { scriptFile = true; break; }
        if (c === "l") { if (k + 1 === a.length) i++; break; }
      }
      continue;
    }
    files.push(a);
  }
  if (!scripts.length && files.length) scripts.push(files.shift());
  if (inPlace) return { ...REPLACEABLE("sed -i(파일 직접 수정)는 쓰지 않는다", ALT_EDIT), files };
  if (scriptFile) return { ...REPLACEABLE("sed -f 스크립트 파일은 내용을 판정할 수 없다", ALT_EDIT), files };
  if (!sandbox && !scripts.every(isSafeSedScript)) return { ...REPLACEABLE("sed 스크립트에 명령 실행·파일 쓰기(e·w·r 등)나 판정할 수 없는 명령이 있다", ALT_EDIT), files };
  return { ...NONE, files };
}

// 허용 규칙에 있는 조회 명령 가운데 파일을 쓰거나 다른 프로그램을 실행하는 옵션
function classifyReaderOptions(base, a) {
  const ALT_REDIRECT = "결과 파일이 필요하면 `> 파일` 리다이렉션(작업 루트 안)이나 Write 도구를 쓴다";
  if (base === "sort" && a.some((x) => /^-[^-]*o/.test(x) || /^--(o|ou|out|outp|outpu|output|com|comp|compr|compre|compres|compress|compress-)/.test(x))) return REPLACEABLE("sort 출력 파일·압축 프로그램 옵션은 쓰지 않는다", ALT_REDIRECT);
  if (base === "uniq" && a.filter((x) => !/^-/.test(x)).length > 1) return REPLACEABLE("uniq의 두 번째 인자(출력 파일)는 쓰지 않는다", ALT_REDIRECT);
  if (base === "tree" && a.some((x) => x === "-o" || /^-o./.test(x))) return REPLACEABLE("tree -o(파일 쓰기)는 쓰지 않는다", ALT_REDIRECT);
  if (base === "find" && a.some((x) => /^-(exec|execdir|ok|okdir|delete|fprint|fprint0|fprintf|fls)$/.test(x))) return REPLACEABLE("find의 실행·삭제·파일 쓰기 동작(-exec -delete -fprint 등)은 쓰지 않는다", "find로 목록만 얻고, 내용 검색은 Grep 도구, 수정은 Edit 도구, 그 밖의 처리는 대상 파일을 이름으로 적은 단일 명령으로 한다");
  if (base === "date" && a.some((x) => /^-s|^--set/.test(x))) return REPLACEABLE("시스템 시간 변경은 하지 않는다", "date는 옵션 없이 조회만 한다");
  return NONE;
}

// 단순 명령이 쓰는 경로(리다이렉션 제외)
function writeTargets(base, a) {
  const pos = a.filter((x) => !/^-/.test(x));
  const opt = (re) => { const out = []; for (let i = 0; i < a.length; i++) { const m = re.exec(a[i]); if (m) out.push(m[1] || a[i + 1] || ""); } return out; };
  if (base === "cp" || base === "install") { const t = opt(/^(?:-t|--target-directory)(?:=(.+))?$/); return t.length ? t : pos.slice(-1); }
  if (["mv", "ln", "tee", "touch", "mkdir", "rm", "rmdir", "truncate", "chmod", "chown", "rsync"].includes(base)) return [...pos, ...opt(/^(?:-t|--target-directory)(?:=(.+))?$/)];
  if (base === "dd") return a.filter((x) => x.startsWith("of=")).map((x) => x.slice(3));
  return [];
}

const DB_CLIENTS = new Set(["psql", "pg_dump", "pg_dumpall", "pg_restore", "pgcli"]);
// 실행 파일 이름(경로·.exe 제외, 소문자): `C:\…\pg_dump.exe`, `/c/Program Files/…/PG_DUMP.EXE` → pg_dump
export const dbClientName = (h) => String(h).replace(/^.*[\\/]/, "").replace(/\.exe$/i, "").toLowerCase();
const isVersionOnly = (a) => a.length === 1 && (a[0] === "--version" || a[0] === "-V");
// 파이프 안에서 함께 써도 allow를 막지 않는 순수 필터(파일 인자 없이 표준 입력만 읽을 때)
const FILTERS = new Set(["head", "tail", "jq", "grep", "wc", "sort", "uniq", "cut", "tr", "cat", "column", "nl", "true"]);

// git add의 광범위 staging 인자: 전체(-A·--all·-u·--update, 긴 옵션 앞부분 포함), 작업 트리 루트(. ./ :/ *), 경로 매직(:(top) 등).
export function isBroadAdd(x) {
  // `:(literal)경로`는 글롭·매직 없이 이름 그대로인 경로 하나라 여기서는 넘기고, isBroadPathspec이 실존 파일인지 따로 본다.
  if ([".", "./", ":/", ":/:", "*", ":"].includes(x) || (/^:[(/]/.test(x) && !x.startsWith(":(literal)"))) return true;
  if (/^--[a-z]/.test(x)) { const n = x.slice(2).split("=")[0]; return "all".startsWith(n) || "update".startsWith(n) || (n.length >= 4 && "no-ignore-removal".startsWith(n)); }
  if (/^-[A-Za-z]+$/.test(x)) for (const ch of x.slice(1)) { if (ch === "A" || ch === "u") return true; }
  return false;
}
// 파일 하나가 아니라 여러 파일을 고르는 경로 지정(2026-12-12 독립 검증): 경로 매직(:!x ·:^x ·:(top)),
// 글롭(* ? [), 폴더(., ./., src/.., 저장소 절대 경로 등 실제로 폴더인 것). 소유자 규칙은 "파일을 이름으로" staging.
// literal=true: git이 글롭·경로 매직 없이 이름 그대로만 해석한다(git --literal-pathspecs, 또는 `:(literal)` 접두).
// 그때는 실존하는 일반 파일 하나(또는 삭제된 정확한 경로 하나)만 가리키므로 `[id]` 같은 Next.js 동적 라우트 파일도 허용한다.
// literal이 아니면 git이 대괄호도 글롭(`[a-z]`)으로 해석해 다른 수정 파일까지 staging하므로(2026-12-15 독립 검증) 모두 광범위로 본다.
export function isBroadPathspec(x, cwd, literal = false) {
  let spec = x;
  if (spec.startsWith(":(literal)")) { spec = spec.slice(":(literal)".length); literal = true; }
  if (spec.startsWith(":")) return true;
  const p = P.resolve(cwd || process.cwd(), nativePath(spec));
  if (literal) {
    try { return !statSync(p).isFile(); } catch { return false; }
  }
  // 글롭 문자. POSIX에서는 백슬래시도 글롭 이스케이프(`packag\e.json`이 package.json이 된다)라 광범위로 본다(Windows에서는 경로 구분자).
  if ((process.platform === "win32" ? /[*?[\]]/ : /[*?[\]\\]/).test(spec)) return true;
  try { return statSync(p).isDirectory(); } catch { return false; }
}
// git commit 의 위치 인자(경로 지정). 값을 받는 옵션의 값은 건너뛴다.
function commitPathspecs(args) {
  const out = [];
  for (let k = 0; k < args.length; k++) {
    const x = args[k];
    if (x === "--") { out.push(...args.slice(k + 1)); break; }
    if (/^--[a-z]/.test(x)) { const n = x.slice(2).split("=")[0]; if (["message", "file", "reuse-message", "reedit-message", "template", "author", "date", "cleanup", "trailer", "fixup", "squash", "pathspec-from-file"].includes(n) && !x.includes("=")) k++; continue; }
    if (/^-[A-Za-z]/.test(x)) { for (let j = 1; j < x.length; j++) { if ("mFCctS".includes(x[j])) { if (j === x.length - 1 && x[j] !== "S") k++; break; } } continue; }
    out.push(x);
  }
  return out;
}
// git add 의 위치 인자(옵션 뒤, -- 뒤 포함). 값을 받는 옵션은 --chmod=… 처럼 = 형태만 허용 목록에 있다.
function addPathspecs(args) {
  const out = [];
  for (let k = 0; k < args.length; k++) {
    if (args[k] === "--") { out.push(...args.slice(k + 1)); break; }
    if (!args[k].startsWith("-")) out.push(args[k]);
  }
  return out;
}
// git commit -a(·--all, 묶음 -am)인지. 값을 받는 단축 옵션(-m -F -C -c -t -S) 뒤의 글자는 값이다.
export function commitStagesAll(args) {
  for (let k = 0; k < args.length; k++) {
    const x = args[k];
    if (x === "--") break;
    if (/^--[a-z]/.test(x)) { const n = x.slice(2).split("=")[0]; if (n.length >= 2 && "all".startsWith(n)) return true; if (["message", "file", "reuse-message", "reedit-message", "template", "author", "date", "cleanup", "trailer", "fixup", "squash"].includes(n) && !x.includes("=")) k++; continue; }
    if (/^-[A-Za-z]/.test(x)) {
      for (let j = 1; j < x.length; j++) {
        const ch = x[j];
        if (ch === "a") return true;
        if ("mFCctS".includes(ch)) { if (j === x.length - 1 && ch !== "S") k++; break; }
      }
    }
  }
  return false;
}

const worst = (...rs) => rs.reduce((w, r) => (RANK[r.decision] && (!RANK[w.decision] || RANK[r.decision] > RANK[w.decision]) ? r : w), rs[0]);

// 단순 명령 하나(리다이렉션 포함)를 판정한다: 동작 판정 + 쓰기 대상 + .env 와일드카드 읽기.
export function classifySegment(rawWords, ctx = {}, redirects = []) {
  const primary = classifyCommand(rawWords, ctx);
  const { words } = normalize(rawWords);
  const extra = [];
  for (const r of redirects) {
    if (!r.op.includes(">")) continue;
    if (/&$/.test(r.op) && /^(\d+|-)$/.test(r.target)) continue; // >&2 같은 fd 복제
    extra.push(classifyWriteTarget(r.target, ctx.cwd));
  }
  if (words.length) {
    const [h, ...a] = words;
    const base = h.replace(/^.*\//, "");
    // 감사 기록 폴더(mju-guard)는 읽기 명령으로만 다룬다(지우기·옮기기·덮어쓰기로 판단 기록을 없애지 않게, 2026-12-16).
    if (a.some((x) => AUDIT_PATH_RE.test(x)) && !AUDIT_READERS.has(base)) extra.push(D("deny", "감사 기록(mju-guard)은 바꾸거나 지우지 않는다. 읽기는 cat·tail·jq 또는 mju-run audit"));
    for (const t of writeTargets(base, a)) extra.push(classifyWriteTarget(t, ctx.cwd));
    extra.push(classifyReaderOptions(base, a));
    if (base === "git") {
      let i = 0;
      let literalSpecs = false; // git --literal-pathspecs: 글롭·경로 매직 없이 이름 그대로만
      let gitCwd = ctx.cwd; // git -C <폴더>: 경로 지정은 그 폴더 기준이다(저장소 루트 기준으로 판정하면 `git -C src add app`이 폴더 staging을 통과한다)
      while (i < a.length && /^-/.test(a[i])) {
        if (a[i] === "--literal-pathspecs") literalSpecs = true;
        if (a[i] === "-C" && a[i + 1] !== undefined) gitCwd = P.resolve(gitCwd || process.cwd(), nativePath(a[i + 1]));
        if (["-C", "-c", "--git-dir", "--work-tree", "--namespace"].includes(a[i])) i++;
        i++;
      }
      const sub = a[i];
      const rest = a.slice(i + 1);
      if (sub === "mv" || sub === "rm") for (const p of rest.filter((x) => !/^-/.test(x))) extra.push(classifyWriteTarget(p, ctx.cwd));
      // 광범위한 staging(2026-12-12 소유자 커밋 규칙): 변경 파일만 경로를 적어 staging한다. 비밀 파일·무관한 변경이 섞이는 것을 막는다.
      if (sub === "add" && (rest.some(isBroadAdd) || addPathspecs(rest).some((x) => isBroadPathspec(x, gitCwd, literalSpecs)))) extra.push(REPLACEABLE("광범위한 staging(git add -A·-u·.)은 쓰지 않는다(소유자 커밋 규칙)", "변경한 파일 경로만 적어 `git add <파일>…` 또는 `mju-run commit -F <메시지 파일> -- <파일>…`(staging 확인·비밀값 검사 포함)"));
      if (sub === "commit" && (commitStagesAll(rest) || commitPathspecs(rest).some((x) => isBroadPathspec(x, gitCwd, literalSpecs)))) extra.push(REPLACEABLE("git commit -a(추적 파일 전체 staging)는 쓰지 않는다(소유자 커밋 규칙)", "변경한 파일만 `git add <파일>…` 뒤 커밋하거나 `mju-run commit -F <메시지 파일> -- <파일>…`"));
      // git grep은 --untracked·--no-index·--no-exclude-standard 로 gitignore된 비밀 파일(.env)까지 읽는다(옵션 축약 포함). 내장 읽기 전용 허용에 맡기지 않는다.
      if (sub === "grep" && rest.some((x) => { if (!/^--[a-z]/.test(x)) return false; const n = x.split("=")[0]; return n.length >= 4 && ["--untracked", "--no-index", "--no-exclude-standard"].some((o) => o.startsWith(n)); })) extra.push(REPLACEABLE("git grep의 추적 밖 파일 검색 옵션(--untracked·--no-index·--no-exclude-standard)은 쓰지 않는다", "Grep 도구나 옵션 없는 git grep을 쓴다"));
      if (["diff", "log", "show", "format-patch"].includes(sub) && rest.some((x) => /^--output(=|$)|^-o/.test(x) || (sub === "format-patch" && /^--output-directory/.test(x)))) extra.push(REPLACEABLE("git 출력 파일 옵션(--output·-o)은 쓰지 않는다", "결과 파일이 필요하면 `> 파일` 리다이렉션(작업 루트 안)을 쓴다"));
    }
    if (READERS.has(base)) {
      let files = a.filter((x) => !/^-/.test(x));
      if (base === "sed") files = primary.files ?? [];
      else if (PATTERN_FIRST.has(base) && !a.some((x) => /^-(e|f)$|^--(regexp|file|expression)/.test(x))) files = files.slice(1);
      if (files.some(globMayReadSecret)) extra.push(D("deny", "와일드카드가 .env 비밀 파일을 가리킬 수 있다"));
    }
  }
  const p = { ...primary };
  delete p.files;
  return extra.length ? worst(p, ...extra) : p;
}

function classifyCommand(rawWords, ctx = {}) {
  const { words } = normalize(rawWords);
  if (!words.length) return NONE;
  const [h, ...a] = words;
  const base = h.replace(/^.*\//, "");
  if (base === "gh") return classifyGh(a);
  if (base === "git") {
    // git -C <dir>, -c k=v 같은 전역 옵션 건너뛰기
    let i = 0;
    while (i < a.length && /^-/.test(a[i])) { if (["-C", "-c", "--git-dir", "--work-tree", "--namespace"].includes(a[i])) i++; i++; }
    if (a[i] === "push") return classifyGitPush(a.slice(i + 1), ctx);
    return NONE;
  }
  if (base === "vercel") return classifyVercel(a);
  if (base === "prisma") return classifyPrisma(a);
  if (base === "supabase") return /^(db|migration)$/.test(a[0] ?? "") && /^(push|reset|repair|dump|lint)$/.test(a[1] ?? "") ? D("ask", "Supabase DB 작업은 승인 절차를 따른다") : NONE;
  // Windows 실행 파일 이름(pg_dump.exe, 경로 포함)도 같은 DB 클라이언트다. 버전만 묻는 호출(--version·-V)은 접속하지 않는다(2026-12-23 출시 오탐).
  if (DB_CLIENTS.has(dbClientName(h))) return isVersionOnly(a) ? NONE : D("ask", "DB 클라이언트 접속은 승인 절차를 따른다");
  if (base === "node" || base === "bun") {
    // 인라인 스크립트(-e·-p·--eval·--print, 표준 입력)는 내용을 판정할 수 없어 확인 창으로 간다(2026-12-11 실측).
    const versionOnly = a.length > 0 && a.every((x) => /^(-v|--version|-h|--help)$/.test(x));
    if (!versionOnly && (a.some((x) => /^-[A-Za-z]*[ep]$/.test(x) && !x.startsWith("--") || /^--(eval|print)(=|$)/.test(x)) || !a.some((x) => !/^-/.test(x)) || a.includes("-"))) return REPLACEABLE(`${base} 인라인 스크립트(-e·-p·표준 입력)는 쓰지 않는다`, "Write 도구로 스크립트 파일(스크래치패드나 /tmp)을 만든 뒤 `node <파일>`로 실행한다. 저장소 데이터 조회는 jq·저장소 도구 스크립트를 쓴다");
    const i = a.findIndex((x) => !/^-/.test(x));
    if (i >= 0) return classifyScript(a[i], a.slice(i + 1));
    return NONE;
  }
  // 패키지 관리자(npm·pnpm·yarn·bun, 옵션 위치 무관): 인자 어디든 MJU 운영 스크립트 이름이 있으면 그 스크립트로 판정한다.
  // 2026-12-23 사고: `npm run --silent operations:production … migrate --apply`가 a[1]만 보던 판정을 빠져나가 판정 없음이 됐다.
  // npx·npm exec·pnpm exec·dlx 뒤의 node <스크립트>도 같은 판정으로 간다(아래 실행 스크립트 찾기).
  if (PKG_MANAGERS.has(base.replace(/\.(cmd|exe|ps1)$/i, ""))) {
    const k = a.findIndex((x) => Object.hasOwn(NPM_SCRIPTS, x));
    if (k >= 0) return classifyScript(NPM_SCRIPTS[a[k]], a.slice(k + 1));
    const n = a.findIndex((x) => /^(node|bun)(\.exe)?$/i.test(x));
    if (n >= 0) { const r = classifyCommand(a.slice(n), ctx); if (r.decision) return r; }
    const j = a.findIndex((x) => knownScript(x));
    if (j >= 0) return classifyScript(knownScript(a[j]), a.slice(j + 1));
  }
  if ((base === "bash" || base === "sh" || base === "zsh") && a[0] === "-c" && a[1] !== undefined) return { ...decide(a[1], ctx), nested: true };
  if (base === "eval") return { ...decide(a.join(" "), ctx), nested: true };
  // 인라인 인터프리터 스크립트(python -c·heredoc·표준 입력, perl -e·-i)는 내용을 판정할 수 없어 분류기·확인 창으로 가고,
  // 대부분 파일 수정이라 Edit·Write로 대체된다(2026-12-11 auto 스레드 정지 사례).
  if (/^python(\d+(\.\d+)?)?$/.test(base)) {
    const k = a.findIndex((x) => !/^-/.test(x) || x === "-");
    const opts = k < 0 ? a : a.slice(0, k);
    const versionOnly = a.length > 0 && a.every((x) => /^(-V|--version|-h|--help)$/.test(x));
    if (!versionOnly && !opts.some((x) => /^-[A-Za-z]*m/.test(x)) && (opts.some((x) => /^-[A-Za-z]*c/.test(x)) || k < 0 || a[k] === "-")) return REPLACEABLE(`${base} 인라인 스크립트(-c·heredoc·표준 입력)는 쓰지 않는다`, `${ALT_EDIT}. 데이터 처리는 jq, 또는 Write 도구로 만든 스크립트 파일을 node로 실행한다`);
  }
  if (base === "perl" && (a.some((x) => /^-[A-Za-z]*[ieE]/.test(x)) || !a.some((x) => !/^-/.test(x)))) return REPLACEABLE("perl 인라인 스크립트·파일 직접 수정(-e·-i)은 쓰지 않는다", ALT_EDIT);
  if (base === "sed") return classifySed(a);
  // mju-run steps <계획>: 계획 안 단계가 거부·확인 대상이면 그 판정을 그대로 낸다(의도가 드러남).
  if ((base === "mju-run" && a[0] === "steps" && a[1]) || (base === "node" && /(^|\/)mju-run\.mjs$/.test(a[0] ?? "") && a[1] === "steps" && a[2])) {
    const planArg = base === "mju-run" ? a[1] : a[2];
    try {
      const cwd = ctx.cwd ?? process.cwd();
      const pp = P.resolve(nativePath(cwd), nativePath(planArg));
      if (!checkRead(pp, "계획")) {
        const r = checkPlan(JSON.parse(readFileSync(pp, "utf8")), cwd);
        if (!r.ok && (r.decision === "deny" || r.decision === "ask")) return D(r.decision, `mju-run 계획: ${r.why}`);
      }
    } catch { /* 판정 없음 */ }
  }
  if (FILTERS.has(base)) return D("filter", "");
  return NONE;
}

const RANK = { deny: 3, ask: 2 };
export function decide(command, ctx = {}) {
  let parsed;
  try { parsed = parseShell(String(command)); } catch { return NONE; }
  // `cd 경로`를 따라 이후 명령의 작업 폴더를 맞춘다(쓰기 대상 판정용, 근사치).
  let cwd = ctx.cwd;
  const results = parsed.segments.map((s) => {
    const r = classifySegment(s.words, { ...ctx, cwd }, s.redirects);
    if (s.words[0] === "cd" && s.words.length <= 2) {
      const t = s.words[1];
      if (!t || t.startsWith("~") || t.includes("$")) cwd = undefined;
      else cwd = t.startsWith("/") ? posix.normalize(t) : posix.join(cwd ?? "", t);
    }
    return { seg: s, r };
  });
  for (const sub of parsed.substs) results.push({ seg: { words: [], redirects: [] }, r: { ...decide(sub, ctx), nested: true } });
  // deny > ask
  let worst = null;
  for (const { r } of results) if (RANK[r.decision] && (!worst || RANK[r.decision] > RANK[worst.decision])) worst = r;
  if (worst) return D(worst.decision, worst.reason);
  // `>|`(noclobber 무시 쓰기)는 리다이렉션으로 해석되지 않아 보호 경로 판정을 우회하므로 대체 방법과 함께 거부한다.
  // 따옴표 안(커밋 메시지 등)의 `>|`는 글자일 뿐이다(2026-12-12 실측 오탐: 커밋 메시지에 ">|"가 있어 커밋이 멈춤).
  if (hasUnquoted(String(command), ">|")) return REPLACEABLE("`>|` 쓰기 리다이렉션은 쓰지 않는다", "`>` 리다이렉션이나 Write 도구를 쓴다");
  // allow는 위험 탐지 층이 아니라 엄격 허용 목록(strictAllow)만 낸다. 위 층의 allow·filter 판정은 쓰지 않는다.
  if (parsed.unsafe) return NONE;
  const s = strictAllow(String(command), ctx);
  if (s.deny) return D("deny", s.reason);
  if (s.ask) return D("ask", s.reason);
  return s.ok ? D("allow", s.reason) : NONE;
}

// ════════════════════════════════════════════════════════════════════════════════════════════════════════════
// 엄격 허용 목록(2026-12-08 개편). allow는 여기서만 나온다.
//   1) 셸 구문: 단순 명령과 && || ; | 줄바꿈, 정해진 리다이렉션만. 확장($ ` ~ {} 대입 키워드 서브셸 백그라운드)이
//      하나라도 있으면 허용하지 않는다. 따옴표·역슬래시는 bash와 같게 풀고(테스트가 실제 bash와 대조), 글롭은
//      실제 파일 시스템에서 bash 규칙대로 펼친 뒤 판정한다.
//   2) 명령·옵션: 명령마다 허용한 옵션 이름만(정확히 일치, 축약 불가), 값을 받는 옵션과 위치 인자의 역할(읽기 경로,
//      쓰기 경로, 패턴, 원격·참조 이름)을 명세대로 해석한다. 모르는 옵션·인자 형태가 있으면 허용하지 않는다.
//   3) 경로: 정규화하고 심볼릭 링크를 따라간 실제 대상이 작업 루트 안이고, 읽기는 비밀 파일이 아니며, 쓰기는 보호
//      경로(.git .claude .github 마이그레이션 .env 셸·도구 설정 등)가 아니어야 한다. 재귀 읽기·복사는 실제 트리를 본다.
// 허용하지 않은(NONE) 명령은 권한 규칙·모드(사람 확인 또는 auto 분류기)가 정한다. 이 가드는 보안 경계가 아니다:
// 저장소 코드를 실행하는 테스트·빌드가 허용되므로, 최종 경계는 GitHub Ruleset·Environments 승인·시크릿 분리다.
// ════════════════════════════════════════════════════════════════════════════════════════════════════════════

const KEYWORDS = new Set(["if", "then", "else", "elif", "fi", "for", "while", "until", "do", "done", "case", "esac", "function", "select", "time", "coproc", "[[", "]]", "!", "{", "}", "in"]);
const NAME_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;

// 셸 명령을 엄격하게 해석한다. 반환: { ok, why?, cmds: [{ words: [{ v, pat, glob, quoted }], redirs: [{ op, fd, target, heredoc }] }] }
export function strictParse(src) {
  const fail = (why) => ({ ok: false, why, cmds: [] });
  const cmds = [];
  let cur = { words: [], redirs: [] };
  let word = null;
  let pendingRedir = null;
  const heredocs = [];
  const n = src.length;
  let i = 0;
  const start = () => { if (!word) word = { v: "", pat: "", glob: false, quoted: false }; };
  const lit = (c, quoted) => { start(); word.v += c; word.pat += /[*?[\]\\]/.test(c) ? "\\" + c : c; if (quoted) word.quoted = true; };
  const glob = (c) => { start(); word.v += c; word.pat += c; word.glob = true; };
  const endWord = () => {
    if (!word) return true;
    const w = word; word = null;
    if (pendingRedir) { const r = pendingRedir; pendingRedir = null; r.target = w; cur.redirs.push(r); return true; }
    cur.words.push(w);
    return true;
  };
  const endCmd = (op) => {
    endWord();
    if (pendingRedir) return false;
    if (!cur.words.length) { if (cur.redirs.length) return false; return op === "\n" || op === "end"; }
    cmds.push(cur); cur = { words: [], redirs: [] }; needCmd = false;
    return true;
  };
  let needCmd = false; // && || | 뒤에는 명령이 와야 한다
  while (i < n) {
    const c = src[i];
    if (c === " " || c === "\t") { endWord(); i++; continue; }
    if (c === "\n") {
      if (!endCmd("\n")) return fail("빈 명령·리다이렉션");
      i++;
      while (heredocs.length) {
        const h = heredocs.shift();
        let found = false;
        while (i < n) {
          const nl = src.indexOf("\n", i);
          const line = src.slice(i, nl < 0 ? n : nl);
          i = nl < 0 ? n : nl + 1;
          if ((h.strip ? line.replace(/^\t+/, "") : line) === h.delim) { found = true; break; }
          if (!h.quoted && /[$`\\]/.test(line)) return fail("확장되는 heredoc 본문");
        }
        if (!found) return fail("heredoc 끝을 찾지 못함");
      }
      continue;
    }
    if (c === "'") {
      const k = src.indexOf("'", i + 1);
      if (k < 0) return fail("닫히지 않은 따옴표");
      const body = src.slice(i + 1, k);
      if (body.includes("\n") && heredocs.length) return fail("heredoc 대기 중 여러 줄 문자열");
      start(); word.quoted = true;
      for (const ch of body) lit(ch, true);
      i = k + 1; continue;
    }
    if (c === '"') {
      start(); word.quoted = true;
      let j = i + 1;
      for (; j < n && src[j] !== '"'; j++) {
        const d = src[j];
        if (d === "$" || d === "`") return fail("큰따옴표 안 확장");
        if (d === "\n" && heredocs.length) return fail("heredoc 대기 중 여러 줄 문자열");
        if (d === "\\" && j + 1 < n && '"\\$`\n'.includes(src[j + 1])) { if (src[j + 1] !== "\n") lit(src[j + 1], true); j++; continue; }
        if (d === "!" ) return fail("큰따옴표 안 !");
        lit(d, true);
      }
      if (j >= n) return fail("닫히지 않은 따옴표");
      i = j + 1; continue;
    }
    if (c === "\\") {
      if (i + 1 >= n) return fail("끝의 역슬래시");
      if (src[i + 1] === "\n") { if (heredocs.length) return fail("heredoc 대기 중 줄 이음"); i += 2; continue; }
      lit(src[i + 1], true); i += 2; continue;
    }
    if (c === "$" || c === "`" || c === "(" || c === ")" || c === "{" || c === "}") return fail(`허용하지 않는 셸 구문 ${c}`);
    if (c === "~" && word === null) return fail("~ 확장");
    if (c === "#" && word === null) return fail("주석");
    if (c === ";") {
      if (src[i + 1] === ";" || src[i + 1] === "&") return fail(";;");
      // needCmd는 명령을 하나 끝낼 때만 풀리므로 여기서 보면 `a | b; c`(파이프 뒤 명령이 이미 있음)까지 막았다(2026-12-16 실측).
      // 연산자 바로 뒤의 빈 명령(`a | ; b`)은 아래 빈 명령 검사가 그대로 막는다.
      if (!cur.words.length && word === null) return fail("빈 명령");
      if (!endCmd(";")) return fail("빈 명령"); i++; continue;
    }
    if (c === "|") {
      if (src[i + 1] === "&") return fail("|&");
      if (!cur.words.length && word === null) return fail("빈 명령");
      if (!endCmd("|")) return fail("빈 명령");
      i += src[i + 1] === "|" ? 2 : 1; needCmd = true; continue;
    }
    if (c === "&") {
      if (src[i + 1] === "&") { if (!cur.words.length && word === null) return fail("빈 명령"); if (!endCmd("&&")) return fail("빈 명령"); i += 2; needCmd = true; continue; }
      if (src[i + 1] === ">") { // &> &>>
        endWord();
        const op = src[i + 2] === ">" ? "&>>" : "&>";
        i += op.length; pendingRedir = { op, fd: null, target: null };
        continue;
      }
      return fail("백그라운드 &");
    }
    if (c === "<" || c === ">") {
      let fd = null;
      if (word && !word.quoted && /^\d+$/.test(word.v)) { fd = word.v; word = null; } else endWord();
      if (pendingRedir) return fail("리다이렉션 대상 없음");
      let op;
      if (c === ">") {
        if (src[i + 1] === ">") op = ">>";
        else if (src[i + 1] === "&") op = ">&";
        else if (src[i + 1] === "|") return fail(">|");
        else op = ">";
      } else {
        if (src.startsWith("<<<", i)) op = "<<<";
        else if (src.startsWith("<<-", i)) op = "<<-";
        else if (src[i + 1] === "<") op = "<<";
        else if (src[i + 1] === "&" || src[i + 1] === ">" || src[i + 1] === "(") return fail("허용하지 않는 리다이렉션");
        else op = "<";
      }
      i += op.length;
      if (op === "<<" || op === "<<-") {
        while (src[i] === " " || src[i] === "\t") i++;
        let delim, quoted = false;
        if (src[i] === "'" || src[i] === '"') {
          const q = src[i]; const k = src.indexOf(q, i + 1);
          if (k < 0) return fail("heredoc 구분자");
          delim = src.slice(i + 1, k); quoted = true; i = k + 1;
        } else {
          const m = /^[A-Za-z0-9_]+/.exec(src.slice(i));
          if (!m) return fail("heredoc 구분자 형식");
          delim = m[0]; i += delim.length;
        }
        if (!NAME_RE.test(delim)) return fail("heredoc 구분자 형식");
        if (i < n && !" \t\n;&|<>".includes(src[i])) return fail("heredoc 구분자 형식");
        heredocs.push({ delim, strip: op === "<<-", quoted });
        cur.redirs.push({ op, fd, target: null, heredoc: true });
        continue;
      }
      pendingRedir = { op, fd, target: null };
      continue;
    }
    if ("*?[".includes(c)) { glob(c); i++; continue; }
    lit(c, false); i++;
  }
  if (heredocs.length) return fail("heredoc 본문 없음");
  if (!endCmd("end")) return fail("빈 명령·리다이렉션");
  if (needCmd) return fail("연산자 뒤 명령 없음");
  if (!cmds.length) return fail("명령 없음");
  for (const cmd of cmds) {
    const h = cmd.words[0];
    if (h.glob) return fail("명령 이름 글롭");
    if (KEYWORDS.has(h.v) && !h.quoted) return fail("셸 키워드");
    if (/^[A-Za-z_][A-Za-z0-9_]*\+?=/.test(h.v)) return fail("변수 대입");
    for (const r of cmd.redirs) if (r.target && (r.target.glob || r.target.v === "")) return fail("리다이렉션 대상");
  }
  return { ok: true, cmds };
}

// ── 경로 ───────────────────────────────────────────────────────────────────────────────────────────────────
const P = process.platform === "win32" ? nodePath.win32 : nodePath.posix;
function nativePath(p) {
  if (process.platform === "win32") { const m = /^\/([a-zA-Z])(\/|$)(.*)$/.exec(p); if (m) return `${m[1].toUpperCase()}:\\${m[3].replace(/\//g, "\\")}`; }
  return p;
}
// 파일·검색 도구의 경로: Claude Code는 `~`·`~/`·`~\`를 홈으로 펼친다(2026-12-13 PR #42 8차 재검증 차단: Grep path "~/저장소")
// 앞뒤 공백·줄바꿈도 잘라 쓴다(9차 재검증 차단: Read ".env.preview.local\n"이 그대로 읽힘)
function toolPath(p) {
  if (typeof p !== "string") return p;
  p = p.trim();
  if (p === "~") return homedir();
  if (/^~[\\/]/.test(p)) return P.join(homedir(), p.slice(2));
  return nativePath(p);
}
function realish(p, depth = 0) {
  // 존재하면 realpath, 없으면 가장 가까운 존재하는 조상의 realpath + 나머지
  let cur = p; const rest = [];
  for (let k = 0; k < 64; k++) {
    // Windows는 native realpath(긴 이름·실제 대소문자로 풂, 8.3 이름 포함)
    try { const r = process.platform === "win32" ? realpathSync.native(cur) : realpathSync(cur); return rest.length ? P.join(r, ...rest.reverse()) : r; } catch { /* 없음 */ }
    // 매달린 링크(대상이 아직 없음): 쓰기는 링크를 따라 대상을 만든다(#96 독립 재검증 기존 결함: `echo x > tmp/c.log`가
    // `../.claude/new.json`을 가리켜도 허용됐다). 링크 값을 따라 다시 푼다(순환은 깊이로 막고, 막히면 판정 불가로 원래 경로가 아닌 값을 준다).
    try {
      if (lstatSync(cur).isSymbolicLink()) {
        if (depth >= 16) return "\0unresolvable-link";
        const t = readlinkSync(cur);
        const r = realish(P.resolve(P.dirname(cur), t), depth + 1);
        return rest.length ? P.join(r, ...rest.reverse()) : r;
      }
    } catch { /* 없음 */ }
    const parent = P.dirname(cur);
    if (parent === cur) return p;
    rest.push(P.basename(cur)); cur = parent;
  }
  return p;
}
let rootsCache = null;
export function workRoots() {
  if (rootsCache) return rootsCache;
  const raw = [process.env.CLAUDE_PROJECT_DIR, process.env.MJU_REPO, "/home/user", "/tmp", "/mnt/project-files", tmpdir()].filter(Boolean);
  const out = new Set();
  // 없는 폴더도 고정 경로로 남긴다(없는 경로는 읽어도 비어 있다). 있으면 실경로도 더한다.
  for (const r of raw) { out.add(P.resolve(r)); try { out.add(realpathSync(r)); } catch { /* 없음 */ } }
  rootsCache = [...out];
  return rootsCache;
}
export function _setRootsForTest(roots) { rootsCache = roots; }
// 시험용: 시스템 임시 폴더 목록을 바꾼다(시험 저장소가 /tmp 안에 있어도 "저장소 안 임시 폴더" 판정을 시험할 수 있게). null이면 기본.
let tempRootsOverride = null;
export function _setTempRootsForTest(roots) { tempRootsOverride = roots; }
const inside = (p, r) => p === r || p.startsWith(r.endsWith(P.sep) ? r : r + P.sep);
const inRoots = (p) => workRoots().some((r) => inside(p, r));
const parts = (p) => p.split(/[\\/]+/).filter(Boolean);

const ENV_SECRET = (b) => /^\.env(\..+)?$/i.test(b) && !/\.(example|sample|template)$/i.test(b) || /^[^/]+\.env(\..+)?$/i.test(b) && !/\.(example|sample|template)$/i.test(b);
// 경로 구성 요소를 Windows·macOS 파일 시스템이 여는 이름으로 맞춘다(2026-12-12 독립 검증, 모든 플랫폼에서 보수적으로 적용):
// 대소문자 무시(.CLAUDE = .claude), 끝 점·공백 제거(".env." ".env " = .env), NTFS 스트림 제거(".env::$DATA" = .env).
// 첫 구성 요소의 드라이브 문자(C:)는 그대로 둔다.
function canonPart(x, k) {
  let y = x;
  if (!(k === 0 && /^[A-Za-z]:$/.test(y)) && y.includes(":")) y = y.slice(0, y.indexOf(":"));
  if (y !== "." && y !== "..") { const z = y.replace(/[. ]+$/, ""); if (z) y = z; }
  return y.toLowerCase();
}
const cparts = (p) => parts(p).map(canonPart);
// 8.3 짧은 이름(ENV~1, PROGRA~1)은 긴 이름을 알 수 없으므로 자동 허용하지 않는다.
const SHORT_NAME = /^[^.~\\/]{1,8}~\d+(\.[^.\\/]{0,3})?$/;
const hasShortName = (p) => parts(p).some((x) => SHORT_NAME.test(x));
export function isSecretPath(p) {
  const ps = cparts(p);
  const b = ps[ps.length - 1] ?? "";
  const cp = ps.join("/");
  if (ENV_SECRET(b)) return "env";
  if (hasShortName(p)) return "short";
  if (ps.some((x) => [".ssh", ".gnupg", ".aws", ".docker", ".kube"].includes(x))) return "cred";
  if (/(^|\/)\.config\/(gh|gcloud|vercel|claude)(\/|$)|(^|\/)\.local\/share\/com\.vercel\.cli(\/|$)/.test(cp)) return "cred";
  // Windows 소유자 PC의 인증 저장소(2026-12-12): %APPDATA%\GitHub CLI, %APPDATA%\com.vercel.cli, DPAPI 보호 파일, 자격 증명 폴더
  if (/(^|\/)github cli(\/|$)|(^|\/)com\.vercel\.cli(\/|$)|(^|\/)microsoft\/(credentials|protect|vault)(\/|$)/.test(cp) || /\.dpapi$/.test(b)) return "cred";
  if ([".netrc", ".git-credentials", ".npmrc", ".pypirc", ".credentials.json", "auth.json", "credentials.json"].includes(b)) return "cred";
  if (/^\/proc\//.test(p)) return "cred";
  return null;
}
const PROTECTED_DIRS = new Set([".git", ".claude", ".github", ".husky", ".ssh", ".config", ".local", ".gnupg", ".vscode", ".idea", "node_modules", "mju-guard"]);
const PROTECTED_FILES = new Set([".gitconfig", ".bashrc", ".bash_profile", ".bash_login", ".bash_logout", ".profile", ".zshrc", ".zprofile", ".zshenv", ".npmrc", ".yarnrc", ".yarnrc.yml", ".gitmodules", ".gitattributes", ".netrc", ".git-credentials", ".envrc", ".mcp.json", "claude.md", "agents.md", "codeowners"]);
export function isProtectedWrite(p) {
  const ps = cparts(p);
  const b = ps[ps.length - 1] ?? "";
  if (hasShortName(p)) return true;
  if (ps.some((x) => PROTECTED_DIRS.has(x))) return true;
  if (PROTECTED_FILES.has(b) || /^\.env/i.test(b) || ENV_SECRET(b)) return true;
  for (let k = 0; k + 1 < ps.length; k++) if (ps[k] === "prisma" && ps[k + 1] === "migrations") return true;
  if (/^\/(etc|opt|usr|bin|sbin|lib|boot|root|var|proc|sys|dev)(\/|$)/i.test(p) && !/^\/dev\/null$/.test(p)) return true;
  return false;
}
// 셸 쓰기 → Write·Edit 도구로 대체(2026-12-21). `.github`(워크플로 제외)와 지침 파일은 관리 설정의 Edit ask 규칙에 없어 파일 도구로는
// 확인 창 없이 쓰고, 병합 단계(소유자 병합 경로)에서 검토한다. 같은 쓰기를 셸로 하면 가드 ask로 스레드가 멈췄다(실측 2건). 그래서 셸 쪽만
// ask → deny + 대체 방법으로 바꾼다. 파일 도구에서도 확인 대상인 경로(워크플로·.claude·.git·마이그레이션·.env)와 그 밖의 보호 경로는
// ask 그대로다. 경로와 링크를 따라간 실제 경로가 모두 해당해야 한다.
const REVIEWED_FILES = new Set(["agents.md", "claude.md", "codeowners"]);
const REPLACEABLE_WRITE_OPS = new Set([">", ">>", "&>", "&>>", "mkdir", "touch", "cp"]);
// 병합 단계에서 검토되는 것은 저장소 안의 파일뿐이다. 저장소 밖(/home/user/CLAUDE.md, 공유 폴더 등)은 ask 그대로 둔다.
function insideGitRepo(p) {
  for (let d = P.dirname(p); ; d = P.dirname(d)) {
    if (existsSync(P.join(d, ".git"))) return true;
    if (d === P.dirname(d)) return false;
  }
}
function isReviewedPath(p) {
  const ps = cparts(p); // 정규화한 이름으로 본다(Windows는 `workflows.`도 workflows다)
  if (!inRoots(p) || !insideGitRepo(p) || PROTECTED_PATHS.some(([re]) => re.test(ps.join("/")))) return false;
  const k = ps.indexOf(".github");
  if (ps.some((x) => x !== ".github" && PROTECTED_DIRS.has(x))) return false;
  if (k >= 0) return !PROTECTED_FILES.has(ps[ps.length - 1]) || REVIEWED_FILES.has(ps[ps.length - 1]);
  return REVIEWED_FILES.has(ps[ps.length - 1] ?? "");
}
function replaceableWrite(abs, why) {
  return REPLACEABLE_WRITE_OPS.has(why) && isReviewedPath(abs) && isReviewedPath(realish(abs));
}
// 새 마이그레이션 폴더(2026-12-16): 저장소 prisma/migrations 바로 아래, 아직 없는 `<14자리 시각>_<이름>` 폴더 하나.
// 폴더를 만드는 것만이다(파일을 바꾸지 않고 되돌릴 수 있음). 기존 마이그레이션 수정·DB 적용은 계속 확인·승인 대상이고,
// 병합 단계에서 추가형이 아닌 마이그레이션은 소유자 병합이다(AGENTS.md 병합 규칙). 내용은 `mju-run migration-new`로 쓴다.
export const MIGRATION_DIR_RE = /^\d{14}_[a-z0-9_]{1,80}$/;
export function isNewMigrationDir(abs) {
  try {
    const dir = P.dirname(abs);
    if (!MIGRATION_DIR_RE.test(P.basename(abs))) return false;
    // lstat: 매달린 링크도 "있음"으로 본다(existsSync는 링크를 따라가 매달린 링크를 없다고 본다, 독립 검증 N2)
    try { lstatSync(abs); return false; } catch (e) { if (e?.code !== "ENOENT") return false; }
    const realDir = realpathSync(dir);
    if (cparts(realDir).slice(-2).join("/") !== "prisma/migrations") return false;
    const root = realpathSync(execFileSync(GIT_BIN, ["rev-parse", "--show-toplevel"], { cwd: realDir, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 3000 }).trim());
    return realDir === P.join(root, "prisma", "migrations") && inRoots(realDir);
  } catch { return false; }
}
// 쓰기 대상이 보호 경로의 조상이면(폴더 통째 복사·이동으로 보호 경로를 덮을 수 있음) 참
function isAncestorOfProtected(p) {
  const b = cparts(p).pop() ?? "";
  if (PROTECTED_DIRS.has(b) || b === "prisma" || b === "migrations") return true;
  try { return readdirSync(p).map((e) => canonPart(e, 1)).some((e) => PROTECTED_DIRS.has(e) || PROTECTED_FILES.has(e) || /^\.env/i.test(e) || e === "prisma"); } catch { return false; }
}

class Ctx {
  constructor(cwd) { this.cwd = cwd; this.reads = []; this.recReads = []; this.writes = []; this.recWrites = []; this.why = null; }
  abs(p) { return P.resolve(this.cwd, nativePath(p)); }
}

// meta=true: 이름·크기·시각·해시·서명만 보는 조회(내용을 출력하지 않음, 2026-12-23 출시 오탐). 작업 루트 밖도 받는다.
// 비밀 파일·인증 정보 저장소(isSecretPath)와 네트워크 경로(UNC, NTLM 인증이 상대 서버로 감)는 그대로 막는다.
const isNetworkPath = (p) => /^(\\\\|\/\/)/.test(String(p));
function checkRead(abs, why, meta = false) {
  const real = realish(abs);
  for (const q of [abs, real]) { const s = isSecretPath(q); if (s) return { deny: s === "env", why: `${why}: 비밀 파일` }; }
  if (meta) return isNetworkPath(abs) || isNetworkPath(real) ? { why: `${why}: 네트워크 경로` } : null;
  if (!inRoots(abs) || !inRoots(real)) return { why: `${why}: 작업 루트 밖` };
  return null;
}
function checkWrite(abs, why) {
  const real = realish(abs);
  for (const q of [abs, real]) if (isProtectedWrite(q)) return { why: `${why}: 보호 경로` };
  if (!inRoots(abs) || !inRoots(real)) return { why: `${why}: 작업 루트 밖` };
  return null;
}
// 재귀 읽기: 트리 안의 비밀 파일(제외 규칙에 걸리지 않는 것)
function scanSecrets(dir, { hidden = true, exclude = () => false, limit = 20000 } = {}) {
  const found = [];
  let seen = 0;
  const walk = (d, depth) => {
    if (depth > 12) throw new Error("too deep");
    let ents;
    try { ents = readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of ents) {
      if (++seen > limit) throw new Error("too many");
      if (!hidden && e.name.startsWith(".")) continue;
      if (["node_modules", ".git", ".next"].includes(e.name)) continue;
      const p = P.join(d, e.name);
      if (exclude(e.name, p)) continue;
      if (e.isDirectory()) walk(p, depth + 1);
      else if (isSecretPath(p)) found.push(p);
    }
  };
  walk(dir, 0);
  return found;
}
function walkTree(root, limit = 5000) {
  const out = [];
  const walk = (d, rel) => {
    let ents;
    try { ents = readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of ents) {
      if (out.length > limit) throw new Error("too many");
      const r = rel ? P.join(rel, e.name) : e.name;
      out.push(r);
      if (e.isDirectory() && !e.isSymbolicLink()) walk(P.join(d, e.name), r);
    }
  };
  walk(root, "");
  return out;
}
const isDir = (p) => { try { return statSync(p).isDirectory(); } catch { return false; } };

// ── 글롭(bash 기본 규칙: dotglob·nullglob·extglob·globstar 꺼짐) ──
function segRegex(seg) {
  let re = "";
  for (let k = 0; k < seg.length; k++) {
    const c = seg[k];
    if (c === "\\") { re += (seg[k + 1] ?? "").replace(/[.*+?^${}()|[\]\\/]/g, "\\$&"); k++; continue; }
    if (c === "*") { re += "[^/]*"; continue; }
    if (c === "?") { re += "[^/]"; continue; }
    if (c === "[") {
      let j = k + 1;
      if (seg[j] === "!" || seg[j] === "^") j++;
      if (seg[j] === "]") j++;
      while (j < seg.length && seg[j] !== "]") j++;
      if (j >= seg.length) { re += "\\["; continue; }
      let body = seg.slice(k + 1, j).replace(/\\(.)/g, "$1");
      if (body.startsWith("!") || body.startsWith("^")) body = "^" + body.slice(1);
      if (/\[:|\[=|\[\./.test(body)) throw new Error("bracket class");
      re += "[" + body.replace(/\\/g, "\\\\").replace(/\]/g, "\\]").replace(/^\^\\\]/, "^\\]") + "]";
      k = j; continue;
    }
    re += c.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");
  }
  return new RegExp(`^${re}$`, "s");
}
const hasGlob = (seg) => /(^|[^\\])[*?[]/.test(seg.replace(/\\\\/g, ""));
const unescape = (seg) => seg.replace(/\\(.)/g, "$1");
export function expandGlob(pat, cwd) {
  const abs = pat.startsWith("/");
  const segs = pat.split("/");
  let bases = [abs ? "/" : ""];
  for (let k = abs ? 1 : 0; k < segs.length; k++) {
    const seg = segs[k];
    const last = k === segs.length - 1;
    if (seg === "") { if (last) bases = bases.map((b) => b + "/"); continue; }
    const next = [];
    if (!hasGlob(seg)) {
      for (const b of bases) next.push(b ? (b.endsWith("/") ? b : b + "/") + unescape(seg) : unescape(seg));
    } else {
      const re = segRegex(seg);
      const dot = unescape(seg).startsWith(".");
      for (const b of bases) {
        const dir = P.resolve(cwd, b || ".");
        let ents = [];
        try { ents = readdirSync(dir); } catch { continue; }
        for (const e of ents.sort(byteCmp)) {
          if (e.startsWith(".") && !dot) continue;
          if (e === "." || e === "..") continue;
          if (re.test(e)) {
            const cand = b ? (b.endsWith("/") ? b : b + "/") + e : e;
            if (!last && !isDir(P.resolve(cwd, cand))) continue;
            next.push(cand);
          }
        }
      }
    }
    bases = next;
    if (!bases.length) return null;
  }
  return bases.length ? bases : null;
}
const byteCmp = (a, b) => (Buffer.compare(Buffer.from(a), Buffer.from(b)));

// ── 옵션 해석 ─────────────────────────────────────────────────────────────────────────────────────────────
// spec: { s: "플래그 문자", sv: "값 받는 문자", l: [긴 이름], lv: [값 필요 긴 이름], lo: [= 값 선택 긴 이름], num: 숫자 옵션 허용,
//         permute: 위치 인자 뒤 옵션 허용(기본 true) }
export function parseOpts(args, spec) {
  const opts = [];
  const pos = [];
  const s = spec.s ?? "", sv = spec.sv ?? "";
  const l = new Set(spec.l ?? []), lv = new Set(spec.lv ?? []), lo = new Set(spec.lo ?? []);
  let dd = false;
  for (let k = 0; k < args.length; k++) {
    const a = args[k];
    if (dd || a === "-" || !a.startsWith("-") || (spec.permute === false && pos.length)) { pos.push(a); continue; }
    if (a === "--") { dd = true; continue; }
    if (a.startsWith("--")) {
      const eq = a.indexOf("=");
      const name = eq < 0 ? a.slice(2) : a.slice(2, eq);
      const val = eq < 0 ? undefined : a.slice(eq + 1);
      if (l.has(name) && val === undefined) { opts.push([name]); continue; }
      if (lo.has(name)) { opts.push([name, val]); continue; }
      if (lv.has(name)) { if (val !== undefined) { opts.push([name, val]); continue; } if (k + 1 >= args.length) return null; opts.push([name, args[++k]]); continue; }
      return null;
    }
    if (spec.num && /^-\d+$/.test(a)) { opts.push(["#", a.slice(1)]); continue; }
    for (let j = 1; j < a.length; j++) {
      const c = a[j];
      if (s.includes(c)) { opts.push([c]); continue; }
      if (sv.includes(c)) { const v = j + 1 < a.length ? a.slice(j + 1) : args[++k]; if (v === undefined) return null; opts.push([c, v]); break; }
      return null;
    }
  }
  return { opts, pos, has: (...names) => opts.some(([o]) => names.includes(o)), vals: (...names) => opts.filter(([o]) => names.includes(o)).map(([, v]) => v), dd };
}

// ── 명령 명세 ─────────────────────────────────────────────────────────────────────────────────────────────
const REF_RE = /^[A-Za-z0-9._\/@^~-]+$/;
const isRefLike = (x) => REF_RE.test(x) && !x.includes("..") || /^[A-Za-z0-9._\/@^~-]+\.\.\.?[A-Za-z0-9._\/@^~-]*$/.test(x);
const reads = (c, list, why) => { for (const p of list) if (p !== "-") c.reads.push([c.abs(p), why]); return true; };
// 이름·크기·해시만 보는 조회(checkRead meta). 네트워크 경로는 펼치기 전 글자로도 본다(Linux는 `//x`를 `/x`로 정규화한다).
const metaReads = (c, list, why) => { for (const p of list) { if (p === "-") continue; if (isNetworkPath(p)) return false; c.reads.push([c.abs(p), why, "meta"]); } return true; };
const writes = (c, list, why) => { for (const p of list) c.writes.push([c.abs(p), why]); return true; };

const SIMPLE = {
  // 이름·크기만 보는 조회
  ls: { s: "aAlhRrtSd1FinscuGopgUvXk", l: ["all", "almost-all", "human-readable", "recursive", "reverse", "directory", "classify", "group-directories-first", "full-time", "inode", "size", "si", "numeric-uid-gid"], lo: ["color", "sort", "time", "time-style", "format", "indicator-style"], run: (c, o) => metaReads(c, o.pos, "ls") },
  du: { s: "shcakbmLxP", sv: "d", l: ["summarize", "human-readable", "total", "all", "apparent-size", "si", "bytes"], lv: ["max-depth"], run: (c, o) => metaReads(c, o.pos, "du") },
  df: { s: "hTikPla", lo: ["output"], l: ["human-readable", "print-type", "inodes", "local", "all", "portability"], run: () => true },
  stat: { s: "Ltf", sv: "c", lv: ["format", "printf"], l: ["dereference", "terse", "file-system"], run: (c, o) => metaReads(c, o.pos, "stat") },
  file: { s: "biLhz", l: ["brief", "mime", "mime-type", "mime-encoding", "dereference", "no-dereference"], run: (c, o) => metaReads(c, o.pos, "file") },
  realpath: { s: "emsqzLP", l: ["canonicalize-existing", "canonicalize-missing", "strip", "no-symlinks", "quiet", "zero", "logical", "physical"], lv: ["relative-to", "relative-base"], run: () => true },
  readlink: { s: "femnqsvz", l: ["canonicalize", "canonicalize-existing", "canonicalize-missing", "no-newline", "quiet", "silent", "verbose", "zero"], run: () => true },
  basename: { s: "asz", sv: "", lv: ["suffix"], l: ["multiple", "zero"], run: () => true },
  dirname: { s: "z", l: ["zero"], run: () => true },
  which: { s: "as", run: () => true },
  tree: { s: "adfilpsughDFrtvUCnJxQNA", sv: "LIP", l: ["noreport", "dirsfirst", "gitignore", "prune", "matchdirs", "ignore-case"], lv: ["filelimit", "sort", "charset"], run: (c, o) => metaReads(c, o.pos, "tree") },
  wc: { s: "lwcmL", l: ["lines", "words", "bytes", "chars", "max-line-length"], run: (c, o) => reads(c, o.pos, "wc") },
  // 내용 읽기
  cat: { s: "nbsAvETet", l: ["number", "number-nonblank", "squeeze-blank", "show-all", "show-ends", "show-tabs", "show-nonprinting"], run: (c, o) => reads(c, o.pos, "cat") },
  head: { s: "qvz", sv: "nc", num: true, l: ["quiet", "silent", "verbose", "zero-terminated"], lv: ["lines", "bytes"], run: (c, o) => reads(c, o.pos, "head") },
  tail: { s: "qvz", sv: "nc", num: true, l: ["quiet", "silent", "verbose", "zero-terminated"], lv: ["lines", "bytes"], run: (c, o) => reads(c, o.pos, "tail") },
  sort: { s: "bdfgiMhnRrVcCmsuz", sv: "ktS", l: ["ignore-leading-blanks", "dictionary-order", "ignore-case", "general-numeric-sort", "ignore-nonprinting", "month-sort", "human-numeric-sort", "numeric-sort", "random-sort", "reverse", "version-sort", "check", "merge", "stable", "unique", "zero-terminated"], lv: ["key", "field-separator", "buffer-size", "parallel"], run: (c, o) => reads(c, o.pos, "sort") },
  uniq: { s: "cdDiuz", sv: "fsw", l: ["count", "repeated", "ignore-case", "unique", "zero-terminated"], lv: ["skip-fields", "skip-chars", "check-chars"], lo: ["all-repeated", "group"], run: (c, o) => o.pos.length <= 1 && reads(c, o.pos, "uniq") },
  cut: { s: "snz", sv: "bcfd", l: ["complement", "only-delimited", "zero-terminated"], lv: ["bytes", "characters", "fields", "delimiter", "output-delimiter"], run: (c, o) => reads(c, o.pos, "cut") },
  tr: { s: "cCdst", l: ["complement", "delete", "squeeze-repeats", "truncate-set1"], run: (c, o) => o.pos.length >= 1 && o.pos.length <= 2 },
  nl: { s: "p", sv: "bdfhilnsvw", run: (c, o) => reads(c, o.pos, "nl") },
  column: { s: "txneJ", sv: "scoNRHOWdl", l: ["table", "fillrows", "json"], lv: ["separator", "output-separator", "table-columns"], run: (c, o) => reads(c, o.pos, "column") },
  comm: { s: "123iz", l: ["check-order", "nocheck-order", "total", "zero-terminated"], lv: ["output-delimiter"], run: (c, o) => o.pos.length === 2 && reads(c, o.pos, "comm") },
  cmp: { s: "blsz", sv: "in", l: ["print-bytes", "verbose", "quiet", "silent"], lv: ["ignore-initial", "bytes"], run: (c, o) => o.pos.length <= 2 && reads(c, o.pos, "cmp") },
  diff: { s: "uNrqsywbBiEZaTtpe", sv: "UC", num: false, l: ["brief", "report-identical-files", "recursive", "new-file", "unidirectional-new-file", "side-by-side", "ignore-all-space", "ignore-space-change", "ignore-blank-lines", "ignore-case", "ignore-tab-expansion", "ignore-trailing-space", "text", "minimal", "suppress-common-lines", "show-c-function", "expand-tabs", "initial-tab", "strip-trailing-cr", "no-dereference"], lv: ["width", "label"], lo: ["unified", "context", "color", "palette"], run: (c, o) => { if (o.pos.length !== 2) return false; if (o.has("r", "recursive")) c.recReads.push(...o.pos.map((p) => [c.abs(p), "diff -r", {}])); return reads(c, o.pos, "diff"); } },
  sha256sum: { s: "btz", l: ["binary", "text", "tag", "zero"], run: (c, o) => metaReads(c, o.pos, "sha256sum") },
  sha1sum: { s: "btz", l: ["binary", "text", "tag", "zero"], run: (c, o) => metaReads(c, o.pos, "sha1sum") },
  md5sum: { s: "btz", l: ["binary", "text", "tag", "zero"], run: (c, o) => metaReads(c, o.pos, "md5sum") },
  // 파일 시스템을 건드리지 않는 명령
  echo: { raw: true, run: () => true },
  printf: { raw: true, run: (c, args) => !args.length || !args[0].startsWith("-v") },
  test: { raw: true, run: () => true },
  true: { raw: true, run: (c, args) => args.length === 0 },
  // 짧은 대기(2026-12-16 실측 `sleep 20; grep …`): 숫자 하나, 10분 이하. 무한·단위 조합은 허용하지 않는다.
  sleep: { raw: true, run: (c, args) => args.length === 1 && /^\d{1,3}(\.\d{1,3})?s?$/.test(args[0]) && parseFloat(args[0]) <= 600 },
  pwd: { s: "LP", run: (c, o) => !o.pos.length },
  whoami: { run: (c, o) => !o.pos.length },
  id: { s: "ugGnr", run: () => true },
  uptime: { s: "ps", l: ["pretty", "since"], run: (c, o) => !o.pos.length },
  uname: { s: "asnrvmpio", l: ["all", "kernel-name", "nodename", "kernel-release", "kernel-version", "machine", "processor", "hardware-platform", "operating-system"], run: (c, o) => !o.pos.length },
  free: { s: "bkmghtwl", l: ["human", "bytes", "kibi", "mebi", "gibi", "total", "wide"], run: (c, o) => !o.pos.length },
  date: { s: "uR", sv: "d", lo: ["iso-8601", "rfc-3339"], lv: ["date"], l: ["utc", "rfc-email"], run: (c, o) => o.pos.every((p) => p.startsWith("+")) },
  ps: { raw: true, run: (c, args) => psArgsSafe(args) },
  // 쓰기
  mkdir: { s: "pv", sv: "m", l: ["parents", "verbose"], lv: ["mode"], run: (c, o) => o.pos.length > 0 && writes(c, o.pos.filter((p) => !isNewMigrationDir(c.abs(p))), "mkdir") },
  touch: { s: "acm", sv: "dt", l: ["no-create"], lv: ["date"], run: (c, o) => o.pos.length > 0 && writes(c, o.pos, "touch") },
  chmod: { s: "v", run: (c, o) => o.pos.length >= 2 && /^([ugoa]*\+x|[0-7]{3,4})$/.test(o.pos[0]) && writes(c, o.pos.slice(1), "chmod") },
};

// find: 이름만 나열한다. 실행·삭제·파일 쓰기 동작(-exec -delete -fprint 등)은 허용하지 않는다.
const FIND_ARG1 = new Set(["-name", "-iname", "-path", "-ipath", "-wholename", "-iwholename", "-regex", "-iregex", "-type", "-xtype", "-maxdepth", "-mindepth", "-size", "-mtime", "-mmin", "-atime", "-amin", "-ctime", "-cmin", "-perm", "-newer", "-user", "-group", "-links", "-printf", "-regextype", "-uid", "-gid", "-inum", "-lname", "-ilname"]);
const FIND_ARG0 = new Set(["-print", "-print0", "-prune", "-not", "!", "-a", "-and", "-o", "-or", "(", ")", "-empty", "-readable", "-writable", "-executable", "-follow", "-depth", "-xdev", "-mount", "-true", "-false", "-nouser", "-nogroup", "-quit", "-ls"]);
SIMPLE.find = { raw: true, run: (c, args) => {
  let k = 0;
  const opts0 = new Set(["-H", "-L", "-P"]);
  while (k < args.length && opts0.has(args[k])) k++;
  const starts = [];
  while (k < args.length && !args[k].startsWith("-") && !["!", "(", ")"].includes(args[k])) starts.push(args[k++]);
  for (; k < args.length; k++) {
    const a = args[k];
    if (FIND_ARG0.has(a)) continue;
    if (FIND_ARG1.has(a)) { if (args[k + 1] === undefined) return false; if (a === "-newer") c.reads.push([c.abs(args[k + 1]), "find -newer"]); k++; continue; }
    return false;
  }
  return metaReads(c, starts.length ? starts : ["."], "find");
} };

// cp·mv: 실제 대상(폴더면 그 안의 이름)과 재귀 복사의 하위 경로까지 본다.
function copyMove(c, o, kind) {
  let srcs, dest, destIsDir;
  const t = o.vals("t", "target-directory");
  if (t.length > 1) return false;
  if (t.length) { srcs = o.pos; dest = t[0]; destIsDir = true; }
  else if (o.has("T", "no-target-directory")) { if (o.pos.length !== 2) return false; [srcs, dest] = [[o.pos[0]], o.pos[1]]; destIsDir = false; }
  else { if (o.pos.length < 2) return false; srcs = o.pos.slice(0, -1); dest = o.pos[o.pos.length - 1]; destIsDir = srcs.length > 1 || isDir(c.abs(dest)); }
  if (!srcs.length) return false;
  const recursive = kind === "mv" || o.has("r", "R", "a", "recursive", "archive");
  for (const s of srcs) {
    const sa = c.abs(s);
    c.reads.push([sa, kind]);
    if (kind === "mv") c.writes.push([sa, "mv 원본"]);
    const target = destIsDir ? P.join(c.abs(dest), P.basename(sa)) : c.abs(dest);
    c.writes.push([target, kind]);
    if (isDir(sa)) {
      if (!recursive) return false;
      if (isAncestorOfProtected(target)) return false;
      let tree;
      try { tree = walkTree(sa); } catch { return false; }
      for (const rel of tree) { c.writes.push([P.join(target, rel), kind]); if (kind === "mv") c.writes.push([P.join(sa, rel), "mv 원본"]); c.reads.push([P.join(sa, rel), kind]); }
    }
  }
  return true;
}
SIMPLE.cp = { s: "rRapfnvuLPHxT", sv: "t", l: ["recursive", "archive", "force", "no-clobber", "verbose", "update", "dereference", "no-dereference", "one-file-system", "no-target-directory"], lv: ["target-directory"], lo: ["preserve"], run: (c, o) => copyMove(c, o, "cp") };
// 임시 파일 정리(2026-12-16 소유자 지시 "임시 파일 정리는 승인 없이", #96 독립 재검증 비차단 1): rm은 대상이 모두 임시 위치일 때만
// 허용한다. 임시 위치는 고정 목록이다(.gitignore처럼 에이전트가 바꿀 수 있는 파일로 정하지 않는다):
//   · 시스템 임시 폴더(os.tmpdir(), /tmp) 안(그 폴더 자체는 아님)
//   · git 저장소 최상위의 임시·생성물 폴더(TEMP_DIRS) 안이면서 그 경로에 git이 추적하는 파일이 없을 때
// 대상 경로의 부모는 실제 경로로 풀어 본다(링크 폴더를 거쳐 다른 곳을 지우지 못하게). rm은 마지막 링크 자체만 지우고 따라가지 않는다.
// 보호 경로·작업 루트 밖은 다른 쓰기와 같이 checkWrite가 거른다. 그 밖(추적 파일·일반 폴더)은 판정 없음(분류기·사람).
const TEMP_DIRS = ["tmp", ".tmp", ".next", "coverage", ".e2e-artifacts", "test-results", "playwright-report", "blob-report", ".vitest", ".turbo"];
const RM_MAX_TARGETS = 500;
function realParent(abs) {
  const base = P.basename(abs);
  if (!base || base === "." || base === "..") return null;
  try { return P.join(realpathSync(P.dirname(abs)), base); } catch { return null; }
}
function isTempTarget(abs, raw = "") {
  // 끝에 `/`가 붙으면(`rm -rf link/`) rm은 링크를 따라가 대상 폴더의 내용을 지운다(실측) → 전체 경로를 실제 경로로 푼다.
  let rp;
  if (/[\\/]\.?$/.test(raw)) { try { rp = realpathSync(abs); } catch { return false; } } else rp = realParent(abs);
  if (!rp) return false;
  for (const t of new Set((tempRootsOverride ?? ["/tmp", tmpdir()]).flatMap((x) => { try { return [P.resolve(x), realpathSync(x)]; } catch { return [P.resolve(x)]; } }))) {
    if (rp !== t && inside(rp, t)) return true;
  }
  let top;
  try { top = realpathSync(execFileSync(GIT_BIN, ["rev-parse", "--show-toplevel"], { cwd: P.dirname(rp), encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 3000 }).trim()); } catch { return false; }
  if (!inRoots(top)) return false;
  const rel = P.relative(top, rp).split(P.sep).join("/");
  if (!rel || rel.startsWith("..") || !TEMP_DIRS.some((d) => rel === d || rel.startsWith(`${d}/`))) return false;
  try { return execFileSync(GIT_BIN, ["ls-files", "-z", "--", rel], { cwd: top, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 3000 }) === ""; } catch { return false; }
}
SIMPLE.rm = { s: "frRvd", l: ["force", "recursive", "verbose", "dir"], run: (c, o) => {
  if (!o.pos.length || o.pos.length > RM_MAX_TARGETS) return false;
  for (const p of o.pos) {
    const abs = c.abs(p);
    if (!isTempTarget(abs, p)) return false;
    c.writes.push([abs, "rm"]);
  }
  return true;
} };
SIMPLE.mv = { s: "fnvuT", sv: "t", l: ["force", "no-clobber", "verbose", "update", "no-target-directory"], lv: ["target-directory"], run: (c, o) => copyMove(c, o, "mv") };

// grep 계열·rg·sed·jq
const GREP = { s: "rRinlLcvwxoqsHhEFGPaIzZTUb", sv: "efmABCd", num: true,
  l: ["recursive", "dereference-recursive", "ignore-case", "no-ignore-case", "line-number", "files-with-matches", "files-without-match", "count", "invert-match", "word-regexp", "line-regexp", "only-matching", "quiet", "silent", "no-messages", "with-filename", "no-filename", "extended-regexp", "fixed-strings", "basic-regexp", "perl-regexp", "text", "null", "null-data", "byte-offset", "initial-tab"],
  lv: ["regexp", "file", "max-count", "after-context", "before-context", "context", "include", "exclude", "exclude-dir", "directories"], lo: ["color", "colour"] };
function grepRun(c, o) {
  const pats = o.vals("e", "regexp");
  const pf = o.vals("f", "file");
  let files = o.pos;
  if (!pats.length && !pf.length) { if (!files.length) return false; files = files.slice(1); }
  reads(c, pf, "grep -f");
  const dir = o.vals("d", "directories");
  if (dir.some((v) => !["read", "skip", "recurse"].includes(v))) return false;
  const rec = o.has("r", "R", "recursive", "dereference-recursive") || dir.includes("recurse");
  if (rec) {
    // GNU grep: --exclude 는 파일에만, --exclude-dir 는 디렉터리에만 적용된다.
    const toRe = (g) => { try { return segRegex(g); } catch { return null; } };
    const fex = o.vals("exclude").map(toRe);
    const dex = o.vals("exclude-dir").map(toRe);
    if (fex.includes(null) || dex.includes(null)) return false;
    const inc = o.vals("include").map((g) => { try { return segRegex(g); } catch { return null; } });
    if (inc.includes(null)) return false;
    const exclude = (name, p) => (isDir(p) ? dex : fex).some((re) => re.test(name)) || (inc.length && !isDir(p) && !inc.some((re) => re.test(name)));
    for (const f of files.length ? files : ["."]) c.recReads.push([c.abs(f), "grep -r", { exclude }]);
  }
  return reads(c, files, "grep");
}
SIMPLE.grep = { ...GREP, run: grepRun };
SIMPLE.egrep = { ...GREP, run: grepRun };
SIMPLE.fgrep = { ...GREP, run: grepRun };
SIMPLE.rg = { s: "iSsnNlcvwxoHIFUuaLqz0", sv: "efgtTmABCMjr", num: false,
  l: ["hidden", "no-ignore", "no-ignore-vcs", "files", "files-with-matches", "files-without-match", "count", "count-matches", "line-number", "no-line-number", "fixed-strings", "word-regexp", "line-regexp", "ignore-case", "smart-case", "case-sensitive", "invert-match", "only-matching", "no-heading", "heading", "vimgrep", "json", "with-filename", "no-filename", "multiline", "trim", "follow", "null", "quiet", "no-messages", "stats", "column", "byte-offset", "text", "pcre2", "type-list", "no-config", "glob-case-insensitive"],
  lv: ["regexp", "file", "glob", "iglob", "type", "type-not", "max-count", "max-depth", "after-context", "before-context", "context", "max-columns", "threads", "sort", "sortr", "replace", "max-filesize"], lo: ["color", "colors"],
  run: (c, o) => {
    if (o.has("z") || o.has("search-zip")) return false;
    const pats = o.vals("e", "regexp"), pf = o.vals("f", "file");
    let files = o.pos;
    if (!pats.length && !pf.length && !o.has("files", "type-list")) { if (!files.length) return false; files = files.slice(1); }
    reads(c, pf, "rg -f");
    const uCount = o.opts.filter(([x]) => x === "u").length;
    const hidden = o.has("hidden", ".") || uCount >= 2 || o.has("a", "text") && false;
    const noIgnore = o.has("no-ignore", "no-ignore-vcs") || uCount >= 1;
    if (hidden || noIgnore) {
      const globs = o.vals("g", "glob", "iglob").map((g) => g.startsWith("!") ? (() => { try { return segRegex(g.slice(1)); } catch { return null; } })() : undefined);
      if (globs.includes(null)) return false;
      const neg = globs.filter(Boolean);
      for (const f of files.length ? files : ["."]) c.recReads.push([c.abs(f), "rg", { hidden, exclude: (name) => neg.some((re) => re.test(name)) }]);
    }
    return reads(c, files, "rg");
  } };
SIMPLE.sed = { s: "nErsuz", sv: "el", num: false, l: ["quiet", "silent", "regexp-extended", "separate", "unbuffered", "null-data", "posix", "debug", "sandbox"], lv: ["expression", "line-length"],
  run: (c, o) => {
    const scripts = o.vals("e", "expression");
    let files = o.pos;
    if (!scripts.length) { if (!files.length) return false; scripts.push(files[0]); files = files.slice(1); }
    if (!scripts.every(isSafeSedScript)) return false;
    return reads(c, files, "sed");
  } };
SIMPLE.jq = { s: "rjcnsSeaCMRe", sv: "", l: ["raw-output", "join-output", "compact-output", "null-input", "slurp", "sort-keys", "exit-status", "ascii-output", "color-output", "monochrome-output", "raw-input", "tab", "seq", "stream", "raw-output0"], lv: ["indent"],
  // --arg/--argjson 은 이름·값 두 개를 받으므로 jqRun 이 직접 처리한다
  run: () => true };
// jq·gojq(gh --jq)는 `env`·`$ENV`로 프로세스 환경 변수(GH_TOKEN 등)를 출력한다. `$ ENV`처럼 띄어 쓸 수도 있으므로
// 프로그램 어디든 단어 env·ENV가 있으면 자동 허용하지 않는다(필드 `.env` 같은 무해한 경우도 보수적으로 제외).
export const jqTouchesEnv = (prog) => /\b(env|ENV)\b/.test(String(prog));
// ps: BSD 옵션 e(`ps e`, `ps auxe`, `ps eww`)는 다른 프로세스의 환경 변수를 출력한다. 대시 없는 묶음에는 e를 받지
// 않는다(대시 묶음 -e는 "모든 프로세스"). 값을 받는 -o·-p·-u·-U·-C 뒤 값은 따로 보고, 형식 이름에 env가 있으면 거부.
function psArgsSafe(args) {
  for (let k = 0; k < args.length; k++) {
    const a = args[k];
    if (/^-[AadefFHjlLMNTwxy]*[opuUC]$/.test(a)) {
      const v = args[++k];
      if (v === undefined || !/^[A-Za-z0-9,%:=_.+-]+$/.test(v) || /env/i.test(v)) return false;
      continue;
    }
    if (/^-[AadefFHjlLMNTwxy]+$/.test(a)) continue;
    if (/^[auxfwrTjlSchHvm]+$/.test(a)) continue;
    if (/^\d+(,\d+)*$/.test(a)) continue;
    return false;
  }
  return true;
}
function jqRun(c, args) {
  const rest = [];
  for (let k = 0; k < args.length; k++) {
    if (args[k] === "--arg" || args[k] === "--argjson") { if (k + 2 >= args.length || !NAME_RE.test(args[k + 1])) return false; k += 2; continue; }
    rest.push(args[k]);
  }
  const o = parseOpts(rest, SIMPLE.jq);
  if (!o) return false;
  if (o.pos.length && jqTouchesEnv(o.pos[0])) return false;
  let files = o.pos;
  if (!o.has("n", "null-input") || files.length) { if (files.length) files = files.slice(1); }
  return reads(c, files, "jq");
}

// ── git ───────────────────────────────────────────────────────────────────────────────────────────────────
const GIT_LOGDIFF_L = ["oneline", "stat", "shortstat", "numstat", "name-only", "name-status", "graph", "decorate", "no-decorate", "all", "reverse", "first-parent", "no-merges", "merges", "patch", "no-patch", "abbrev-commit", "no-abbrev-commit", "follow", "left-right", "cherry-pick", "cherry-mark", "cached", "staged", "exit-code", "quiet", "check", "summary", "raw", "full-index", "binary", "minimal", "histogram", "patience", "no-color", "no-prefix", "no-renames", "ignore-all-space", "ignore-space-change", "ignore-blank-lines", "ignore-cr-at-eol", "function-context", "full-history", "simplify-merges", "topo-order", "date-order", "author-date-order", "boundary", "source", "use-mailmap", "regexp-ignore-case", "extended-regexp", "fixed-strings", "perl-regexp", "all-match", "invert-grep", "no-walk", "no-ext-diff", "no-textconv", "show-signature", "notes", "no-notes", "show-linear-break", "relative-date", "remotes", "branches", "tags", "dirstat", "compact-summary", "irreversible-delete", "text", "pickaxe-all", "pickaxe-regex", "merge", "diff-merges", "combined-all-paths", "dense", "parents", "children", "count", "walk-reflogs", "ancestry-path", "no-index-placeholder"];
const GIT_LOGDIFF_LV = ["author", "committer", "since", "after", "until", "before", "grep", "max-count", "skip", "date", "diff-filter", "format", "pretty", "abbrev", "stat-width", "stat-count", "unified", "inter-hunk-context", "find-renames", "find-copies", "break-rewrites", "word-diff", "word-diff-regex", "color-moved", "src-prefix", "dst-prefix", "relative", "anchored", "diff-algorithm", "submodule", "min-parents", "max-parents", "encoding", "expand-tabs", "decorate-refs", "decorate-refs-exclude", "exclude", "glob", "since-as-filter", "dirstat", "line-prefix", "ignore-submodules", "color", "color-words", "merge-base"];
const GIT_LOGDIFF_LO = ["stat", "decorate", "abbrev", "color", "relative", "word-diff", "color-moved", "find-renames", "find-copies", "break-rewrites", "dirstat", "diff-merges", "notes", "submodule", "ignore-submodules", "expand-tabs", "relative-date", "remotes", "branches", "tags", "glob", "merge", "format", "pretty", "date", "date-order", "graph", "oneline", "patch"];
const GIT_READ = {
  log: { s: "pusazqvwbWMCDRBimgEFP", sv: "nSGLU", num: true },
  show: { s: "pusazqvwbWMCDRBEFPm", sv: "nSGU", num: false },
  whatchanged: { s: "pusazqvwbMCDR", sv: "nSG", num: true },
  diff: { s: "pusazqvwbWMCDRBRa", sv: "SGU", num: false, extraL: ["no-index-never"] },
  shortlog: { s: "snec", sv: "w", lv: ["group", "format"], l: ["summary", "numbered", "email", "committer"] },
};
const GIT_SIMPLE = {
  status: { s: "sbzvu", lo: ["porcelain", "untracked-files", "ignored", "ignore-submodules", "column"], l: ["short", "branch", "long", "verbose", "show-stash", "ahead-behind", "no-ahead-behind", "renames", "no-renames", "null"] , pathspec: true },
  "rev-parse": { s: "q", l: ["abbrev-ref", "verify", "quiet", "show-toplevel", "git-dir", "is-inside-work-tree", "is-inside-git-dir", "is-bare-repository", "is-shallow-repository", "symbolic", "symbolic-full-name", "absolute-git-dir", "show-prefix", "show-cdup", "git-common-dir", "show-superproject-working-tree", "all", "branches", "tags", "remotes", "short", "local-env-vars"], lo: ["short", "abbrev-ref", "path-format", "branches", "tags", "remotes"], refs: true },
  "ls-files": { s: "cdmoiskutvfz", sv: "x", l: ["cached", "deleted", "modified", "others", "ignored", "stage", "killed", "unmerged", "full-name", "error-unmatch", "directory", "no-empty-directory", "exclude-standard", "recurse-submodules", "eol", "deduplicate", "sparse"], lv: ["exclude", "format"], lo: ["abbrev"], pathspec: true },
  "merge-base": { s: "a", l: ["is-ancestor", "all", "octopus", "fork-point", "independent"], refs: true },
  "rev-list": { s: "n", sv: "", num: true, l: ["count", "all", "left-right", "first-parent", "no-merges", "merges", "reverse", "topo-order", "date-order", "boundary", "cherry-pick", "cherry-mark", "left-only", "right-only", "branches", "tags", "remotes", "ancestry-path", "objects", "quiet"], lv: ["max-count", "since", "until", "after", "before", "author", "committer", "grep", "skip"], refs: true, pathspec: true },
  "cat-file": { s: "tspe", l: ["mailmap"], refs: true },
  describe: { l: ["tags", "always", "long", "exact-match", "contains", "all", "first-parent"], lo: ["abbrev", "dirty", "broken", "match", "exclude", "candidates"], refs: true },
  reflog: { s: "n", num: true, lv: ["max-count", "date", "format", "pretty"], l: ["oneline", "all", "relative-date"], refs: true, noSub: ["expire", "delete", "drop", "write"] },
  blame: { s: "wsetlnpfcb", sv: "L", lo: ["M", "C", "abbrev", "date", "color-lines", "color-by-age"], l: ["porcelain", "line-porcelain", "incremental", "show-stats", "show-name", "show-number", "show-email", "root", "minimal", "progress", "no-progress"], refs: true, pathspec: true },
  grep: { s: "nivwlLchHoEFPqzIaWp", sv: "eABCm", num: true, l: ["cached", "untracked", "no-index-never", "ignore-case", "line-number", "word-regexp", "files-with-matches", "files-without-match", "count", "only-matching", "extended-regexp", "fixed-strings", "perl-regexp", "basic-regexp", "quiet", "null", "full-name", "heading", "break", "show-function", "function-context", "all-match", "invert-match", "column", "recurse-submodules", "exclude-standard", "no-exclude-standard", "text"], lv: ["max-depth", "max-count", "after-context", "before-context", "context", "threads"], lo: ["color"], pattern: true, refs: true, pathspec: true },
  "show-ref": { s: "dsq", l: ["heads", "tags", "head", "dereference", "verify", "quiet", "hash", "exists"], lo: ["abbrev", "hash"], refs: true },
  "for-each-ref": { lv: ["format", "sort", "count", "points-at", "merged", "no-merged", "contains", "no-contains"], l: ["shell", "perl", "python", "tcl", "ignore-case"], refs: true },
  "ls-tree": { s: "rtdlz", l: ["name-only", "name-status", "object-only", "full-name", "full-tree", "long"], lo: ["abbrev", "format"], refs: true, pathspec: true },
  "name-rev": { l: ["name-only", "tags", "all", "always", "undefined", "no-undefined", "annotate-stdin"], lv: ["refs", "exclude"], refs: true },
  "count-objects": { s: "vH", l: ["verbose", "human-readable"] },
  "check-ignore": { s: "qvnz", l: ["quiet", "verbose", "non-matching", "no-index"], pathspec: true },
  "symbolic-ref": { s: "q", l: ["short", "quiet"], refs: true, maxPos: 1 },
};
function gitPathArgs(c, list) {
  // 위치 인자 중 실제로 있는 파일·폴더(또는 경로처럼 보이는 것)는 읽기 대상으로 본다(git diff 의 암묵적 --no-index 등)
  for (const x of list) {
    if (x.includes(":") && !x.startsWith("/") && !x.startsWith(".")) continue; // rev:path
    const a = c.abs(x);
    if (existsSync(a) || x.startsWith("/") || x.startsWith("..")) c.reads.push([a, "git 경로"]);
  }
  return true;
}
function gitRead(c, sub, args) {
  let spec;
  if (GIT_READ[sub]) {
    const g = GIT_READ[sub];
    spec = { s: g.s, sv: g.sv, num: g.num, l: [...GIT_LOGDIFF_L, ...(g.l ?? [])], lv: [...GIT_LOGDIFF_LV, ...(g.lv ?? [])], lo: GIT_LOGDIFF_LO };
  } else spec = GIT_SIMPLE[sub];
  if (!spec) return false;
  const o = parseOpts(args, spec);
  if (!o) return false;
  if (o.opts.some(([n, v]) => (n === "U" || n === "n" || n === "max-count" || n === "skip" || n === "unified") && !/^\d+$/.test(v ?? "0"))) return false;
  if (spec.noSub && spec.noSub.includes(o.pos[0])) return false;
  if (spec.maxPos !== undefined && o.pos.length > spec.maxPos) return false;
  if (sub === "status" && o.pos.length && !spec.pathspec) return false;
  return gitPathArgs(c, o.pos);
}

const GIT_REMOTE = "origin";
const claudeBranch = (b) => /^claude\/[A-Za-z0-9._\/-]+$/.test(b) && !b.includes("..") && !b.endsWith("/") && !b.endsWith(".lock");
function gitPush(c, args, branch) {
  const o = parseOpts(args, { s: "unqv", l: ["set-upstream", "dry-run", "quiet", "verbose", "no-verify", "porcelain"] });
  if (!o || o.dd) return false;
  const [remote, ...refspecs] = o.pos;
  if (remote !== GIT_REMOTE || !refspecs.length) return false;
  for (const r of refspecs) {
    const colon = r.indexOf(":");
    if (r.startsWith("+") || colon === 0 || r.indexOf(":", colon + 1) >= 0) return false;
    let src = colon < 0 ? r : r.slice(0, colon);
    let dst = colon < 0 ? r : r.slice(colon + 1);
    if (!isRefLike(src) || src.includes("..")) return false;
    if (dst === "HEAD" || dst === "@") { if (colon >= 0) return false; const b = branch(); if (!b) return false; dst = b; }
    dst = dst.replace(/^refs\/heads\//, "");
    if (!claudeBranch(dst)) return false;
  }
  return true;
}
function gitRun(c, args, branch) {
  // 전역 옵션: -C <dir>, --no-pager 만
  let k = 0;
  while (k < args.length && args[k].startsWith("-")) {
    const a = args[k];
    if (a === "--no-pager" || a === "-P" || a === "--literal-pathspecs") { k++; continue; }
    if (a === "-C") { const d = args[k + 1]; if (d === undefined) return false; const abs = c.abs(d); if (checkRead(abs, "git -C")) return false; c.cwd = abs; k += 2; continue; }
    return false;
  }
  const sub = args[k];
  const rest = args.slice(k + 1);
  if (sub === undefined) return false;
  if (GIT_READ[sub] || GIT_SIMPLE[sub]) return gitRead(c, sub, rest);
  const P_ = (spec) => parseOpts(rest, spec);
  let o;
  switch (sub) {
    case "push": return gitPush(c, rest, branch);
    case "fetch":
      o = P_({ s: "pqvtn", l: ["prune", "prune-tags", "tags", "no-tags", "quiet", "verbose", "all", "unshallow", "update-shallow", "dry-run", "atomic", "no-recurse-submodules", "progress", "no-progress", "write-fetch-head", "no-write-fetch-head", "append", "no-auto-gc"], lv: ["depth", "deepen", "shallow-since", "shallow-exclude", "negotiation-tip", "jobs"] });
      if (!o || o.dd) return false;
      if (o.has("all") ? o.pos.length > 0 : (o.pos.length && o.pos[0] !== GIT_REMOTE)) return false;
      // 받을 참조 이름만. `src:dst`·`+`는 로컬 참조(origin/vercel 등)를 임의로 옮길 수 있어 허용하지 않는다(2026-12-12 독립 검증).
      return o.pos.slice(1).every((r) => /^[A-Za-z0-9._\/@-]+$/.test(r));
    case "pull":
      o = P_({ s: "qvr", l: ["no-edit", "ff-only", "ff", "no-ff", "no-rebase", "quiet", "verbose", "autostash", "no-autostash", "no-recurse-submodules", "no-stat", "stat", "no-commit", "commit", "no-verify", "prune", "tags", "no-tags", "unshallow"], lo: ["rebase"], lv: ["depth"] });
      if (!o || o.dd) return false;
      if (o.vals("rebase").some((v) => v !== undefined && !["true", "false", "merges", "interactive-never"].includes(v))) return false;
      if (o.pos.length && o.pos[0] !== GIT_REMOTE) return false;
      return o.pos.slice(1).every(isRefLike);
    case "ls-remote":
      o = P_({ s: "htq", l: ["heads", "tags", "branches", "refs", "quiet", "symref", "exit-code", "get-url"], lv: ["sort"] });
      if (!o || o.dd) return false;
      if (o.pos.length && !(o.pos[0] === GIT_REMOTE || /^https:\/\/github\.com\/[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+(\.git)?$/.test(o.pos[0]))) return false;
      return o.pos.slice(1).every((x) => /^[A-Za-z0-9._\/*-]+$/.test(x));
    case "add":
      o = P_({ s: "Auvn", sv: "", l: ["all", "update", "verbose", "dry-run", "intent-to-add", "ignore-removal", "no-all", "renormalize"], lo: [] });
      if (!o) return false;
      for (const p of o.pos) { const a = c.abs(p.replace(/^:\(literal\)/, "")); if (isSecretPath(a) || isSecretPath(realish(a))) return false; if (!inRoots(a)) return false; }
      return true;
    case "rm":
      o = P_({ s: "rqnf", l: ["cached", "quiet", "dry-run", "ignore-unmatch", "force", "sparse"] });
      if (!o || !o.pos.length) return false;
      return writes(c, o.pos, "git rm");
    case "mv":
      o = P_({ s: "fknv", l: ["force", "dry-run", "verbose"] });
      if (!o || o.pos.length < 2) return false;
      for (const p of o.pos) c.writes.push([c.abs(p), "git mv"]);
      if (isDir(c.abs(o.pos[o.pos.length - 1]))) for (const p of o.pos.slice(0, -1)) c.writes.push([P.join(c.abs(o.pos[o.pos.length - 1]), P.basename(p)), "git mv"]);
      return true;
    case "commit":
      o = P_({ s: "aqsnv", sv: "mFC", l: ["all", "amend", "no-edit", "quiet", "allow-empty", "allow-empty-message", "signoff", "no-signoff", "no-verify", "verify", "only", "include", "dry-run", "short", "porcelain", "no-status", "status", "reset-author"], lv: ["message", "file", "author", "date", "fixup", "squash", "reuse-message", "cleanup", "trailer"] });
      if (!o) return false;
      reads(c, o.vals("F", "file"), "commit -F");
      return gitPathArgs(c, o.pos);
    case "switch":
      o = P_({ s: "dq", sv: "cC", l: ["detach", "discard-changes", "quiet", "no-track", "track", "guess", "no-guess"], lv: ["create", "force-create"] });
      if (!o || o.pos.length > 2) return false;
      return [...o.pos, ...o.vals("c", "C", "create", "force-create")].every((x) => x === "-" || isRefLike(x));
    case "checkout":
      o = P_({ s: "q", sv: "bB", l: ["detach", "quiet", "no-track", "track"] });
      if (!o || o.dd || o.pos.length > 2) return false;
      if (o.pos.length === 2 && !o.vals("b", "B").length) return false;
      return [...o.pos, ...o.vals("b", "B")].every((x) => (x === "-" || isRefLike(x)) && !existsSync(c.abs(x)));
    case "restore":
      o = P_({ s: "Sq", l: ["staged", "quiet"] });
      if (!o || !o.has("S", "staged") || !o.pos.length) return false;
      return gitPathArgs(c, o.pos);
    case "stash": {
      const sc = rest[0] && !rest[0].startsWith("-") ? rest[0] : "push";
      const r2 = rest[0] === sc ? rest.slice(1) : rest;
      if (sc === "list") return !!parseOpts(r2, { lv: ["format", "pretty", "max-count"], l: ["oneline"], s: "n", num: true });
      if (sc === "show") { const q = parseOpts(r2, { s: "pu", l: ["stat", "patch", "name-only", "include-untracked"] }); return !!q && q.pos.length <= 1 && q.pos.every((x) => /^(stash@\{\d+\}|\d+)$/.test(x)); }
      if (sc === "pop" || sc === "apply") { const q = parseOpts(r2, { s: "q", l: ["index", "quiet"] }); return !!q && q.pos.length <= 1 && q.pos.every((x) => /^\d+$/.test(x)); }
      if (sc === "push") { const q = parseOpts(r2, { s: "ukq", sv: "m", l: ["include-untracked", "keep-index", "quiet", "staged"], lv: ["message"] }); return !!q && gitPathArgs(c, q.pos); }
      return false;
    }
    case "merge":
      o = P_({ s: "qn", sv: "m", l: ["no-edit", "ff-only", "no-ff", "ff", "squash", "abort", "continue", "quit", "quiet", "no-verify", "no-commit", "commit", "stat", "no-stat", "log", "no-log", "allow-unrelated-histories"], lv: ["message"] });
      if (!o) return false;
      return o.pos.every(isRefLike);
    case "cherry-pick":
      o = P_({ s: "xn", sv: "m", l: ["abort", "continue", "skip", "quit", "no-commit", "allow-empty", "keep-redundant-commits", "ff"], lv: ["mainline"] });
      if (!o) return false;
      return o.pos.every(isRefLike);
    case "branch":
      o = P_({ s: "arvlqd", l: ["all", "remotes", "verbose", "list", "show-current", "quiet", "no-color", "omit-empty", "ignore-case"], lv: ["contains", "no-contains", "merged", "no-merged", "sort", "format", "points-at"], lo: ["color", "column", "abbrev"] });
      if (!o) return false;
      if (o.has("d")) return o.pos.length >= 1 && o.pos.every(isRefLike) && o.opts.every(([x]) => ["d", "q"].includes(x));
      if (o.has("l", "list") || o.has("a", "all", "r", "remotes")) return o.pos.every((x) => /^[A-Za-z0-9._\/*-]+$/.test(x));
      if (o.pos.length > 2) return false;
      return o.pos.every(isRefLike);
    case "remote":
      if (!rest.length || (rest.length === 1 && (rest[0] === "-v" || rest[0] === "--verbose"))) return true;
      if (rest[0] === "get-url" && rest.length === 2 && rest[1] === GIT_REMOTE) return true;
      if (rest[0] === "show" && rest.length === 2 && rest[1] === GIT_REMOTE) return true;
      return false;
    case "config":
      if (rest.length === 1 && (rest[0] === "--list" || rest[0] === "-l")) return true;
      if (rest.length === 2 && ["--get", "--get-all", "--get-regexp"].includes(rest[0]) && /^[A-Za-z0-9._-]+$/.test(rest[1])) return true;
      return false;
    case "tag":
      o = P_({ s: "ln", num: true, l: ["list", "contains", "merged", "no-merged"], lv: ["sort", "format", "points-at"] });
      if (!o) return false;
      return o.pos.length === 0 || o.has("l", "list") && o.pos.every((x) => /^[A-Za-z0-9._\/*-]+$/.test(x));
    case "version": case "--version": return rest.length === 0;
    default: return false;
  }
}

// ── gh ────────────────────────────────────────────────────────────────────────────────────────────────────
// pflag 단축 플래그 묶음까지 해석한다(-iX PUT, -XPUT, -if k=v). 모르는 플래그가 있으면 null.
export function strictGhApi(args) {
  const BOOL = { i: "include", "--include": "include", "--paginate": "paginate", "--silent": "silent", "--verbose": "verbose", "--slurp": "slurp" };
  const VAL = { X: "method", H: "header", q: "jq", t: "template", f: "raw-field", F: "field", p: "preview" };
  const LONGVAL = { "--method": "method", "--header": "header", "--jq": "jq", "--template": "template", "--raw-field": "raw-field", "--field": "field", "--preview": "preview", "--input": "input", "--cache": "cache" };
  const got = [];
  const pos = [];
  for (let k = 0; k < args.length; k++) {
    const a = args[k];
    if (a === "--") { pos.push(...args.slice(k + 1)); break; }
    if (a.startsWith("--")) {
      const eq = a.indexOf("=");
      const name = eq < 0 ? a : a.slice(0, eq);
      if (BOOL[name] && eq < 0) { got.push([BOOL[name]]); continue; }
      if (LONGVAL[name]) { const v = eq < 0 ? args[++k] : a.slice(eq + 1); if (v === undefined) return null; got.push([LONGVAL[name], v]); continue; }
      return null;
    }
    if (a.startsWith("-") && a.length > 1) {
      for (let j = 1; j < a.length; j++) {
        const ch = a[j];
        if (ch === "i") { got.push(["include"]); continue; }
        if (VAL[ch]) { let v = j + 1 < a.length ? a.slice(j + 1) : args[++k]; if (v === undefined) return null; if (v.startsWith("=") && j + 1 < a.length) v = v.slice(1); got.push([VAL[ch], v]); break; }
        return null;
      }
      continue;
    }
    pos.push(a);
  }
  if (pos.length !== 1) return null;
  const methods = got.filter(([n]) => n === "method").map(([, v]) => v.toUpperCase());
  const fields = got.filter(([n]) => n === "field" || n === "raw-field").map(([n, v]) => [n, v]);
  const input = got.filter(([n]) => n === "input").map(([, v]) => v);
  const method = methods.length ? methods[methods.length - 1] : fields.length || input.length ? "POST" : "GET";
  let ep = pos[0];
  if (/^https?:\/\//.test(ep)) { if (!ep.startsWith("https://api.github.com/")) return null; ep = ep.slice("https://api.github.com/".length); }
  ep = ep.replace(/^\//, "");
  const fieldMap = {};
  for (const [, kv] of fields) { const e = kv.indexOf("="); if (e <= 0) return null; fieldMap[kv.slice(0, e)] = kv.slice(e + 1); }
  return { method, endpoint: ep.replace(/[?#].*$/, ""), rawEndpoint: ep, fields, fieldMap, input, opts: got };
}
const ROUTINE_STRICT = [
  ["POST", /^pulls$/, (f) => f.base === "vercel" && /^claude\/[A-Za-z0-9._\/-]+$/.test(f.head ?? "")],
  ["PATCH", /^pulls\/\d+$/, (f) => f.base === undefined || f.base === "vercel"],
  ["POST", /^pulls\/\d+\/requested_reviewers$/],
  ["POST", /^pulls\/\d+\/comments$/],
  ["POST", /^pulls\/\d+\/comments\/\d+\/replies$/],
  ["POST", /^pulls\/\d+\/ccr\/(ready_for_review|convert_to_draft)$/],
  ["POST", /^pulls\/\d+\/ccr\/comments\/\d+\/resolve$/],
  ["POST", /^issues$/],
  ["PATCH", /^issues\/\d+$/],
  ["POST", /^issues\/\d+\/comments$/],
  ["PATCH", /^issues\/comments\/\d+$/],
  ["POST", /^issues\/\d+\/assignees$/],
  ["POST", /^issues\/\d+\/labels$/],
];
function ghRun(c, args) {
  const [sub, ...rest] = args;
  if (sub === "api") {
    const g = strictGhApi(rest);
    if (!g) return false;
    if (g.opts.some(([n, v]) => n === "jq" && jqTouchesEnv(v))) return false;
    if (!/^[A-Za-z0-9._\/{}-]+$/.test(g.endpoint) || g.endpoint.includes("..")) return false;
    // 필드 값 @파일 은 파일 내용을 싣는다(-F)
    for (const [n, kv] of g.fields) if (n === "field" && kv.slice(kv.indexOf("=") + 1).startsWith("@")) c.reads.push([c.abs(kv.slice(kv.indexOf("=") + 2)), "gh api -F @"]);
    for (const f of g.input) if (f !== "-") c.reads.push([c.abs(f), "gh api --input"]);
    if (g.method === "GET" || g.method === "HEAD") return g.endpoint !== "graphql";
    // 자율 처리 워크플로 실행(소유자 지시 2026-12-16, isRoutineDispatch와 같은 조건): 정확한 경로, 선언된 입력값만, 같은 키 중복 없음, @파일 없음
    if (g.method === "POST" && /\/actions\/workflows\/[^/]+\/dispatches$/.test(g.endpoint)) {
      if (g.input.length || g.fields.length !== Object.keys(g.fieldMap).length || g.rawEndpoint !== g.endpoint) return false;
      if (Object.values(g.fieldMap).some((v) => v.startsWith("@"))) return false;
      return dispatchOk(g.endpoint, g.fieldMap);
    }
    const prefix = `repos/${REPO}/`;
    if (!g.endpoint.toLowerCase().startsWith(prefix.toLowerCase())) return false;
    const r = g.endpoint.slice(prefix.length);
    return ROUTINE_STRICT.some(([m, re, chk]) => m === g.method && re.test(r) && (!chk || chk(g.fieldMap)));
  }
  const READ_SUBS = { run: ["view", "list"], pr: ["view", "list", "diff", "checks"], issue: ["view", "list"], repo: ["view"], release: ["list", "view"], workflow: ["list", "view"], auth: ["status"] };
  if (READ_SUBS[sub]?.includes(rest[0])) {
    const o = parseOpts(rest.slice(1), { s: "v", sv: "qtLsbwjc", l: ["log", "log-failed", "exit-status", "verbose", "json-fields", "name-only", "patch", "required", "hostname-never"], lv: ["json", "jq", "template", "limit", "state", "branch", "workflow", "job", "attempt", "author", "label", "search", "base", "head", "event", "status", "user", "commit", "created"] });
    if (!o) return false;
    if (sub === "auth" && o.opts.some(([n]) => n === "t" || n === "show-token")) return false;
    if (o.opts.some(([n, v]) => (n === "q" || n === "jq") && jqTouchesEnv(v))) return false;
    return o.pos.every((x) => /^[A-Za-z0-9._#\/:-]+$/.test(x));
  }
  return false;
}

// ── vercel(조회만) ─────────────────────────────────────────────────────────────────────────────────────────
function vercelRun(c, args) {
  const o = parseOpts(args, { sv: "S", l: ["json", "yes-never", "debug", "logs"], lv: ["scope", "environment", "meta", "limit", "since", "until", "level", "output"] });
  if (!o) return false;
  if (o.has("output")) return false;
  const [sub, sub2, ...more] = o.pos;
  if (sub === "--version" || sub === "whoami" || sub === "help") return true;
  if (sub === "ls" || sub === "list") return o.pos.length <= 2;
  if (sub === "inspect" || sub === "logs") return o.pos.length === 2;
  if (sub === "env" && (sub2 === "ls" || sub2 === "list")) return more.length <= 1;
  if ((sub === "api" || sub === "curl") && o.pos.length === 2 && o.opts.length === 0) return /^\/[A-Za-z0-9._\/?=&-]*$/.test(sub2);
  return false;
}

// ── node·npm·npx·bash 스크립트 ────────────────────────────────────────────────────────────────────────────────
const NODE_SCRIPTS = {
  "scripts/dev/gh-get.mjs": () => true,
  "scripts/context/task-state.mjs": () => true,
  "scripts/context/token-usage.mjs": () => true,
  "scripts/ci/ci-digest.mjs": () => true,
  "scripts/ci/merge-readiness.mjs": () => true,
  "scripts/ci/merge-watch.mjs": () => true,
  "scripts/ci/pr-risk.mjs": () => true,
  "scripts/ci/pr-events.mjs": () => true,
  "scripts/ci/delivery-metrics.mjs": () => true,
  "scripts/cloud/build-env-setup.mjs": (a) => a.every((x) => x === "--check"),
  "scripts/cloud/permissions/harness.mjs": () => true,
  "scripts/deployments/rollback.mjs": (a) => a.includes("--dry-run"),
  // 2026-12-23 출시 오탐: 배포 계획만 출력(Vercel·DB 호출 전 종료), 배포 뒤 공개 응답 헤더·런타임 로그 개수만 읽는 점검
  "scripts/deployments/deploy.mjs": (a) => (a[0] === "preview" || a[0] === "production") && a.includes("--dry-run"),
  "scripts/regression/security-headers-hosted.mjs": (a) => (a[0] === "preview" || a[0] === "production") && (a.length === 1 || (a.length === 3 && a[1] === "--expect-csp" && ["off", "report-only", "enforce"].includes(a[2]))),
  "scripts/operations/post-deploy-watch.mjs": (a) => /^dpl_[A-Za-z0-9]{1,64}$/.test(a[0] ?? "") && (a[1] === "--watch" ? a.length <= 4 && a.slice(2).every((x) => /^\d{1,2}$/.test(x)) : a[1] === "--around" && /^[0-9T:.+Z-]{10,40}$/.test(a[2] ?? "") && a.length <= 4 && (a.length < 4 || /^\d{1,2}$/.test(a[3]))),
  ".github/tools/setup/delivery-setup.mjs": (a) => !a.some((x) => ["--apply", "first-preview", "restore", "--first-preview"].includes(x) || x.startsWith("--apply")),
  "scripts/ci/dependabot-cleanup.mjs": (a) => !a.some((x) => x.startsWith("--apply")),
  // 2026-12-12 통합 하네스
  ".github/tools/setup/preview-isolation-setup.mjs": (a) => a.length === 0,
  "scripts/cloud/permissions/prompt-count.mjs": () => true,
  "scripts/cloud/managed/mju-run.mjs": (a, c) => mjuRunArgsOk(a, c),
  // Bootstrap·Self-update: 조회(status)와 로더 생성(loader)만. --out 은 쓰기 검사, 원격은 기본 저장소만.
  "scripts/cloud/bootstrap.mjs": (a, c) => bootstrapArgsOk(a, c),
  // 로컬 임시 테스트 DB(PGlite, 127.0.0.1, 저장소 .local-db만, 상속된 DB 주소를 지우고 고정 로컬 주소만 넘김, PREVIEW-ISOLATION.md 6장).
  // 소유자 정책(2026-12-12): 로컬 임시 DB는 개별 승인 없이 자율. run 안쪽 명령은 같은 허용 목록으로 다시 판정한다(2026-12-16).
  "scripts/db/local-test-db.mjs": (a, c) => localDbArgsOk(a, c),
};
function localDbArgsOk(a, c) {
  if (!c) return false;
  const [sub, ...rest] = a;
  const dash = rest.indexOf("--");
  const flags = dash < 0 ? rest : rest.slice(0, dash);
  const inner = dash < 0 ? [] : rest.slice(dash + 1);
  if (!flags.every((f) => f === "--reset")) return false;
  if (sub === "url" || sub === "reset") return rest.length === 0;
  if (sub === "up") return dash < 0;
  if (sub !== "run" || !inner.length) return false;
  if (inner[0] === "psql") return psqlLocalOk(inner.slice(1));
  if (!["node", "npm", "npx"].includes(inner[0])) return false;
  try { return runCommand(c, inner, () => null); } catch { return false; }
}
// local-test-db run 안의 psql: 접속 대상 인자 없음(실행기가 PGHOST·PGPORT 등으로 로컬 서버를 지정하고 상속 PG*는 모두 지운다,
// 2026-12-16 독립 검증 B1), 메타 명령(\! 셸 실행 등)·파일 실행·psqlrc 없음.
const PSQL_SQL_RISKY = /\b(copy|program|lo_import|lo_export|lo_from_bytea|pg_read_file|pg_read_binary_file|pg_ls_dir|pg_stat_file|pg_file_write|dblink\w*|postgres_fdw|create\s+server|create\s+extension|alter\s+system|set\s+role|load)\b/i;
function psqlLocalOk(args) {
  if (process.env.PSQLRC || existsSync(P.join(homedir(), ".psqlrc"))) return false;
  for (let k = 0; k < args.length; k++) {
    const x = args[k];
    if (["-A", "-t", "-At", "-tA", "-X", "-q", "--no-align", "--tuples-only", "--no-psqlrc", "--quiet"].includes(x)) continue;
    if (x === "-v" || x === "--set") { const v = args[++k]; if (v !== "ON_ERROR_STOP=1") return false; continue; }
    if (x === "-v" + "ON_ERROR_STOP=1" || x === "--set=ON_ERROR_STOP=1") continue;
    // 파일·프로그램·다른 서버에 닿는 SQL(COPY … TO/FROM·PROGRAM, 대용량 객체 파일 함수, 서버 파일 함수, dblink·fdw)은 받지 않는다.
    if (x === "-c" || x === "--command") { const q = args[++k]; if (typeof q !== "string" || q.includes("\\") || PSQL_SQL_RISKY.test(q)) return false; continue; }
    return false;
  }
  return true;
}
function bootstrapArgsOk(a, c) {
  if (!c) return false;
  const [sub, ...rest] = a;
  if (sub !== "status" && sub !== "loader") return false;
  for (let i = 0; i < rest.length; i += 2) {
    const [k, v] = [rest[i], rest[i + 1]];
    if (v === undefined) return false;
    if (k === "--remote") { if (v !== "https://github.com/oyueo-mm/mju-lost-found.git") return false; }
    else if (sub === "loader" && k === "--commit") { if (!/^[0-9a-f]{40}$/.test(v)) return false; }
    else if (sub === "loader" && k === "--out") c.writes.push([c.abs(v), "bootstrap loader --out"]);
    else return false;
  }
  return true;
}
// mju-run(명령 실행 하네스) 인자: 실행기 자신이 각 단계를 다시 판정하므로 여기서는 하위 명령과 형태만 본다.
// steps <계획 파일>은 계획의 모든 단계가 지금 허용 목록 안일 때만 허용한다(실행기도 실행 직전에 다시 판정).
let mjuRunPlanCheck = null; // (planPath, cwd) => boolean, 아래에서 설정
const MJU_RECORD_FLAGS = new Set(["--pr", "--sha", "--session", "--details-file", "--risk", "--result", "--blockers", "--owner", "--scope", "--decision", "--model", "--basis"]);
function mjuRunArgsOk(a, c) {
  // 읽기 검사(c.reads)를 할 수 없으면 허용하지 않는다(2026-12-12 독립 검증: -F .env 가 커밋 메시지로 새던 문제).
  if (!c) return false;
  const [sub, ...rest] = a;
  if (sub === "check") { const r2 = rest[0] === "--ps" ? rest.slice(1) : rest; return r2[0] === "--" && r2.length >= 2; }
  if (sub === "push") return rest.length === 0 || (rest.length === 2 && rest[0] === "--branch" && claudeBranch(rest[1]));
  if (sub === "commit") {
    const dd = rest.indexOf("--");
    if (dd < 0 || dd === rest.length - 1) return false;
    const head = rest.slice(0, dd), files = rest.slice(dd + 1);
    if (!(head.length === 2 && (head[0] === "-F" || head[0] === "-m"))) return false;
    if (head[0] === "-F") c.reads.push([c.abs(head[1]), "mju-run commit -F"]);
    for (const f of files) { if (isBroadAdd(f) || f.startsWith("-") || isBroadPathspec(f, c.cwd, true)) return false; c.reads.push([c.abs(f), "mju-run commit"]); }
    return true;
  }
  if (sub === "steps") return rest.length === 1 && !!c && !!mjuRunPlanCheck && mjuRunPlanCheck(c.abs(rest[0]), c.cwd);
  // 2026-12-16: 진단·감사 요약(읽기 전용), 새 마이그레이션 파일 만들기(실행기가 새 폴더·이 브랜치 마이그레이션만 쓰고 비밀값 검사)
  if (sub === "doctor") return rest.every((x) => x === "--offline" || x === "--json");
  // 검증된 읽기 전용 Production 상태 조회(PROD_STATUS): 실행기가 실행 직전에 코드가 검토된 커밋과 같은지 확인한다.
  if (sub === "prod-status") return Object.hasOwn(PROD_STATUS, rest[0] ?? "") && (rest.length === 1 || (rest.length === 3 && rest[1] === "--approval-reference" && APPROVAL_REF.test(rest[2]) && !/STANDING/i.test(rest[2])));
  // CI 재실행: 실행기가 실행을 읽어 이 저장소 ci.yml·claude/*·실패·시도 3회 미만만 다시 돌린다(배포 워크플로 거부).
  if (sub === "ci-rerun") return rest.length === 1 && /^\d{1,15}$/.test(rest[0]);
  if (sub === "audit") {
    for (let k = 0; k < rest.length; k++) {
      const x = rest[k];
      if (x === "--json" || x === "--verify") continue;
      if (x === "--since") { if (!/^\d{1,4}[hd]$/.test(rest[++k] ?? "")) return false; continue; }
      if (x === "--dir") { const d = rest[++k]; if (!d) return false; c.reads.push([c.abs(d), "mju-run audit --dir"]); continue; }
      return false;
    }
    return true;
  }
  // 위임 체계 기록 게시(2026-12-17): 실행기가 현재 head·이 세션·구현 세션 여부·형식·비밀값을 확인하고 이 저장소 PR 댓글 하나만 쓴다.
  if (sub === "record") {
    const [kind, ...fl] = rest;
    if (!["verify", "security", "decision"].includes(kind) || fl.length % 2 !== 0) return false;
    for (let k = 0; k < fl.length; k += 2) {
      if (!MJU_RECORD_FLAGS.has(fl[k])) return false;
      if (fl[k] === "--details-file") c.reads.push([c.abs(fl[k + 1]), "mju-run record --details-file"]);
    }
    return true;
  }
  // PR 만들기(2026-12-17 코디네이터 사례 2: 명령 치환 체인이 확인 창): 실행기가 현재 claude/* 브랜치가 원격과 같은지 확인하고
  // vercel 대상 PR 하나를 만든 뒤 소유자 지정·리뷰 요청(실패해도 계속). 본문 파일은 비밀값·개인정보·위임 기록 표식 검사.
  if (sub === "pr-create") {
    for (let k = 0; k < rest.length; k++) {
      const x = rest[k];
      if (x === "--draft") continue;
      if (x === "--title") { if (!rest[++k]) return false; continue; }
      if (x === "--body-file") { const f = rest[++k]; if (!f) return false; c.reads.push([c.abs(f), "mju-run pr-create --body-file"]); continue; }
      return false;
    }
    return rest.includes("--title") && rest.includes("--body-file");
  }
  if (sub === "migration-new") {
    const [name, flag, file, ...more] = rest;
    if (!/^[a-z0-9_]{1,80}$/.test(name ?? "") || flag !== "-F" || !file) return false;
    if (more.length && !(more.length === 2 && more[0] === "--replace" && MIGRATION_DIR_RE.test(more[1]))) return false;
    c.reads.push([c.abs(file), "mju-run migration-new -F"]);
    return true;
  }
  return false;
}
function repoRoot(c) {
  try { return realpathSync(execFileSync(GIT_BIN, ["rev-parse", "--show-toplevel"], { cwd: c.cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 3000 }).trim()); } catch { return null; }
}
function repoScript(c, rel, table) {
  const root = repoRoot(c);
  if (!root) return null;
  let real;
  try { real = realpathSync(c.abs(rel)); } catch { return null; }
  for (const k of Object.keys(table)) if (real === P.join(root, ...k.split("/"))) return k;
  return null;
}
function nodeRun(c, args) {
  if (args.length === 1 && (args[0] === "-v" || args[0] === "--version")) return true;
  if (!args.length || args[0].startsWith("-")) return false;
  const key = repoScript(c, args[0], NODE_SCRIPTS);
  return !!key && NODE_SCRIPTS[key](args.slice(1), c);
}
const NPM_RUN = new Set(["lint", "build", "test", "download-model", "operations:validate"]);
const PKG = /^(@[a-z0-9._-]+\/)?[a-z0-9._-]+(@[A-Za-z0-9.^~<>=*|+-]+)?$/;
function npmRun(c, args) {
  const [sub, ...rest] = args;
  const flags = (allowed) => rest.every((x) => !x.startsWith("-") || allowed.includes(x));
  switch (sub) {
    case "-v": case "--version": return rest.length === 0;
    case "test": case "t": return rest.length === 0 || rest[0] === "--" && rest.slice(1).every((x) => !/^--(config|root|dir|outputFile|output-file)/.test(x));
    case "run": case "run-script": return NPM_RUN.has(rest[0]) && (rest.length === 1 || rest[1] === "--" && rest[0] === "test");
    case "ci": {
      // 저장소의 고정 도구 폴더(잠금 파일 있음)에 스크립트 없이 설치: npm ci --ignore-scripts --prefix .github/tools/<secrets|vercel-cli>
      const k = rest.indexOf("--prefix");
      if (k >= 0) {
        const dir = rest[k + 1] ?? "";
        const others = rest.filter((_, j) => j !== k && j !== k + 1);
        const root = repoRoot(c);
        if (!root || !rest.includes("--ignore-scripts")) return false;
        let real; try { real = realpathSync(c.abs(dir)); } catch { return false; }
        if (![".github/tools/secrets", ".github/tools/vercel-cli"].some((t) => real === P.join(root, ...t.split("/")))) return false;
        return others.every((x) => ["--ignore-scripts", "--no-audit", "--no-fund", "--prefer-offline"].includes(x));
      }
      return flags(["--ignore-scripts", "--no-audit", "--no-fund", "--prefer-offline"]) && rest.every((x) => x.startsWith("-"));
    }
    case "install": case "i": case "add":
      return flags(["-D", "--save-dev", "-E", "--save-exact", "--no-save", "--ignore-scripts", "--no-audit", "--no-fund", "--legacy-peer-deps", "--prefer-offline", "-O", "--save-optional"]) && rest.filter((x) => !x.startsWith("-")).every((x) => PKG.test(x));
    case "uninstall": case "remove": case "rm": case "un":
      return flags(["-D", "--save-dev", "--no-save"]) && rest.filter((x) => !x.startsWith("-")).every((x) => PKG.test(x)) && rest.some((x) => !x.startsWith("-"));
    case "update": case "up": return flags(["--no-save"]) && rest.filter((x) => !x.startsWith("-")).every((x) => PKG.test(x));
    case "ls": case "list": return rest.every((x) => ["--all", "--json", "--long", "--omit=dev", "--prod", "--production"].includes(x) || /^--depth=\d+$/.test(x) || PKG.test(x));
    case "view": case "info": case "show": return rest.every((x) => x === "--json" || /^[A-Za-z0-9@._\/^~<>=*|-]+$/.test(x)) && rest.some((x) => !x.startsWith("-"));
    case "outdated": return rest.every((x) => ["--json", "--long", "--all"].includes(x));
    case "audit": return rest.every((x) => ["--json", "--omit=dev", "--production"].includes(x) || /^--audit-level=(low|moderate|high|critical)$/.test(x));
    default: return false;
  }
}
const SAFE_ARG = /^[A-Za-z0-9._\/:=@,%+^-]+$/;
function npxRun(c, args) {
  const [tool, ...rest] = args;
  const plain = (allowedFlags, allowedValFlags = []) => {
    for (let k = 0; k < rest.length; k++) {
      const x = rest[k];
      // 위치 인자: 안전 글자, 또는 작업 루트 안에 실제로 있는 파일(예: src/app/(main)/post/[id]/x.test.ts). 테스트 도구는 이것을 필터로만 쓴다.
      if (!x.startsWith("-")) { if (!SAFE_ARG.test(x) && !(/^[^\0\n\r]+$/.test(x) && existsSync(c.abs(x)) && !checkRead(c.abs(x), "npx"))) return false; c.reads.push([c.abs(x), "npx 인자"]); continue; }
      const name = x.includes("=") ? x.slice(0, x.indexOf("=")) : x;
      if (allowedFlags.includes(x)) continue;
      if (allowedValFlags.includes(name)) { if (!x.includes("=")) { k++; if (rest[k] === undefined) return false; } continue; }
      return false;
    }
    return true;
  };
  switch (tool) {
    case "vitest": return plain(["run", "--run", "--silent", "--coverage", "--no-file-parallelism", "-u", "--update", "--passWithNoTests", "--changed"], ["--reporter", "-t", "--testNamePattern", "--project", "--bail", "--pool", "--maxWorkers", "--minWorkers", "--testTimeout", "--config", "-c", "--dir", "--shard", "--sequence.shuffle"]) && !rest.includes("watch");
    case "eslint": return plain(["--fix", "--cache", "--quiet", "--no-cache"], ["--max-warnings", "--format", "-f", "--ext"]);
    case "tsc": return plain(["--noEmit", "--pretty", "--listFiles", "--showConfig", "--version", "-v"], ["-p", "--project"]);
    case "next": return (rest[0] === "typegen" || rest[0] === "build") && rest.length === 1;
    case "prisma": return ["generate", "validate", "format", "version", "-v", "--version"].includes(rest[0]) && rest.slice(1).every((x, k, arr) => ["--config", "--schema", "--no-hints"].includes(x) || ["--config", "--schema"].includes(arr[k - 1]) && SAFE_ARG.test(x) || /^--(config|schema)=[A-Za-z0-9._\/-]+$/.test(x));
    case "playwright": return rest[0] === "test" && (() => { const r2 = rest.slice(1); rest.splice(0, rest.length, ...r2); return plain(["--list", "--quiet", "--forbid-only", "-x"], ["--project", "--grep", "-g", "--grep-invert", "--reporter", "--workers", "-j", "--retries", "--timeout", "--config", "-c", "--shard"]); })();
    default: return false;
  }
}
const BASH_SCRIPTS = { "scripts/ci/verify.sh": (a) => a.every((x) => ["--skip-install", "--skip-build"].includes(x)), "scripts/cloud/session-start.sh": (a) => a.length === 0 };
// 이 가드가 (인자 조건만 맞으면) 확인 없이 실행하는 저장소 스크립트. 위임 체계(scripts/ci/delegation.mjs)는 이 파일들과 그
// import를 예약(소유자 병합)으로 두고, scripts/ci/boundary.test.ts가 이 목록과 예약 목록이 어긋나지 않는지 시험한다
// (2026-12-17 위임 체계 재검증 차단 2: 내용과 무관하게 무확인 실행되는 코드가 위임 병합되면 자기 우회 경로가 된다).
export const AUTO_RUN_SCRIPTS = Object.freeze([...Object.keys(NODE_SCRIPTS), ...Object.keys(BASH_SCRIPTS)]);
function bashRun(c, args) {
  if (!args.length || args[0].startsWith("-")) return false;
  const key = repoScript(c, args[0], BASH_SCRIPTS);
  return !!key && BASH_SCRIPTS[key](args.slice(1));
}

// DB 클라이언트 버전 조회(2026-12-23 출시 오탐: 서명된 pg_dump 확인). 접속 인자 없이 --version·-V 하나만. 실행 파일은 PATH의 이름이거나,
// 작업 루트 밖(설치된 프로그램)의 절대 경로다. 작업 루트 안의 같은 이름 파일은 에이전트가 만든 것일 수 있어 받지 않는다. 네트워크 경로 제외.
function dbClientVersionOk(c, h, args) {
  if (!isVersionOnly(args) || isNetworkPath(h)) return false;
  if (!/[\\/]/.test(h)) return /^[A-Za-z0-9_.-]+$/.test(h);
  const abs = c.abs(h);
  if (!P.isAbsolute(nativePath(h))) return false;
  const real = realish(abs);
  return !inRoots(abs) && !inRoots(real) && !isNetworkPath(real);
}

// ── 판정 ─────────────────────────────────────────────────────────────────────────────────────────────────
function runCommand(c, words, branch) {
  const [h, ...args] = words;
  switch (h) {
    case "git": return gitRun(c, args, branch);
    case "gh": return ghRun(c, args);
    case "vercel": return vercelRun(c, args);
    case "node": return nodeRun(c, args);
    case "npm": return npmRun(c, args);
    case "npx": return args[0] === "vercel" ? vercelRun(c, args.slice(1)) : npxRun(c, args);
    case "bash": return bashRun(c, args);
    case "jq": return jqRun(c, args);
    case "mju-run": return mjuRunArgsOk(args, c);
    case "cd": {
      if (args.length !== 1 || args[0] === "-") return false;
      const a = c.abs(args[0]);
      if (checkRead(a, "cd") || !isDir(a)) return false;
      c.cwd = a; return true;
    }
  }
  if (DB_CLIENTS.has(dbClientName(h))) return dbClientVersionOk(c, h, args);
  const spec = SIMPLE[h];
  if (!spec) return false;
  if (spec.raw) return spec.run(c, args);
  const o = parseOpts(args, spec);
  if (!o) return false;
  return spec.run(c, o, args);
}

// ctx: { cwd, branch? }. 반환 { ok, reason } — ok면 셸 명령 전체가 허용 목록 안이다.
export function strictAllow(command, ctx = {}) {
  const parsed = strictParse(command);
  if (!parsed.ok) return { ok: false, reason: parsed.why };
  const cwd0 = ctx.cwd ? P.resolve(nativePath(ctx.cwd)) : process.cwd();
  const c = new Ctx(cwd0);
  let branchCache;
  const branch = () => { if (ctx.branch !== undefined) return ctx.branch; if (branchCache === undefined) branchCache = currentBranch(c.cwd); return branchCache; };
  const names = new Set();
  for (const cmd of parsed.cmds) {
    // 글롭을 실제 파일 시스템에서 펼친다(일치가 없으면 bash처럼 그대로 둔다). 쓰기 명령의 글롭은 순서가 의미를 바꿀 수 있어 거부한다.
    const words = [];
    for (const w of cmd.words) {
      if (!w.glob) { words.push(w.v); continue; }
      if (["cp", "mv", "mkdir", "touch", "chmod", "git", "gh", "node", "npm", "npx", "bash", "cd", "vercel"].includes(cmd.words[0].v)) return { ok: false, reason: "글롭 인자" };
      let ex;
      try { ex = expandGlob(w.pat, c.cwd); } catch { return { ok: false, reason: "글롭 해석" }; }
      if (ex && ex.length > 2000) return { ok: false, reason: "글롭 결과가 너무 많음" };
      words.push(...(ex ?? [w.v]));
    }
    for (const r of cmd.redirs) {
      if (r.heredoc || r.op === "<<<") continue;
      const t = r.target.v;
      if (r.op === ">&") { if (!/^[12]$/.test(t)) return { ok: false, reason: "리다이렉션" }; continue; }
      if (r.fd !== null && !/^[012]$/.test(r.fd)) return { ok: false, reason: "리다이렉션 fd" };
      if (t === "/dev/null") continue;
      if (r.op === "<") c.reads.push([c.abs(t), "<"]);
      else c.writes.push([c.abs(t), r.op]);
    }
    // command -v|-V <이름…>은 which와 같은 위치 조회다(normalize와 같은 규칙)
    if (words[0] === "command" && /^-[vV]$/.test(words[1] ?? "") && words.length > 2) words.splice(0, 2, "which");
    let ok;
    try { ok = runCommand(c, words, branch); } catch { ok = false; }
    if (!ok) return { ok: false, reason: `허용 목록 밖: ${words[0]}` };
    names.add(words[0]);
  }
  for (const [p, why, kind] of c.reads) { const e = checkRead(p, why, kind === "meta"); if (e) return { ok: false, reason: e.why, deny: e.deny }; }
  // 보호 경로 쓰기는 Claude Code 내장 판정(편집 허용 등)에 맡기지 않고 직접 확인을 요구한다.
  // 그중 Write·Edit 도구로 같은 일을 확인 창 없이 할 수 있는 것(REVIEWED_WRITES)은 대체 방법과 함께 거부한다(PERMISSIONS.md 12장).
  let bad = null;
  for (const [p, why] of c.writes) {
    const e = checkWrite(p, why);
    if (!e) continue;
    if (e.why.endsWith("보호 경로") && replaceableWrite(p, why)) return { ok: false, reason: REPLACEABLE(`셸로 ${P.basename(p)} 쓰기(${why})는 하지 않는다`, `${ALT_EDIT}. 새 파일은 Write 도구가 상위 폴더까지 만든다(mkdir 불필요). 여러 파일이면 파일마다 Write 한 번씩`).reason, deny: true };
    bad ??= { ok: false, reason: e.why, ask: e.why.endsWith("보호 경로") };
  }
  if (bad) return bad;
  for (const [p, why, opt] of c.recReads) {
    if (!isDir(p)) continue;
    // 재귀 읽기 범위 안에 비밀 파일이 있으면 Claude Code 내장 읽기 전용 허용에 맡기지 않고 거부한다.
    try { if (scanSecrets(realish(p), opt).length) return { ok: false, reason: `${why}: 범위 안에 비밀 파일`, deny: true }; } catch { return { ok: false, reason: `${why}: 범위가 너무 커 비밀 파일 확인 불가. 대체: 검색 범위를 좁히거나(예: src) Grep 도구를 쓴다`, deny: true }; }
  }
  return { ok: true, reason: `허용 목록: ${[...names].join(", ")}` };
}

// 테스트용: 허용된 명령의 단순 명령 단어(글롭 펼치기 전)
export function strictWords(command) {
  const p = strictParse(command);
  return p.ok ? p.cmds.map((c) => c.words.map((w) => w.v)) : null;
}

// ════════════════════════════════════════════════════════════════════════════════════════════════════════════
// 통합 하네스(2026-12-12): ALLOW · REWRITE · DENY · ASK
//   ALLOW   : 엄격 허용 목록(위) 안의 명령.
//   REWRITE : 그대로는 판정할 수 없지만(변수·반복문·PATH 설정) 의미가 같은 단순 명령으로 결정론적으로 펼칠 수 있는 명령.
//             펼친 명령이 허용 목록 안일 때만 updatedInput(펼친 명령)과 allow를 낸다. Claude Code는 바뀐 입력에 deny·ask 규칙을
//             다시 적용한다. 펼친 명령이 deny·ask면 그 판정을 낸다(반복문으로 .env를 읽는 등 의도가 드러남).
//   DENY    : 소유자 전용 동작, 비밀값 접근, 대체 가능한 명령(사유에 대체 방법).
//   ASK     : 사람이 결정해야 하는 동작. 확인 창에 목적·영향 범위·변경 대상·위험·되돌리기·권장 선택을 한국어로 싣는다.
//   PowerShell(Windows): 제한된 문법만 해석해 같은 판정 엔진(bash 단어)으로 옮겨 판정한다. 해석할 수 없는 명령은 위험 신호만 본다.
// ════════════════════════════════════════════════════════════════════════════════════════════════════════════

// 따옴표(작은·큰)와 역슬래시 밖에 needle이 있는지(heredoc 본문은 구분하지 않으므로 보수적으로 찾힌다)
export function hasUnquoted(src, needle) {
  let q = null;
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (q === "'") { if (c === "'") q = null; continue; }
    if (c === "\\") { i++; continue; }
    if (q === '"') { if (c === '"') q = null; continue; }
    if (c === "'" || c === '"') { q = c; continue; }
    if (src.startsWith(needle, i)) return true;
  }
  return false;
}

// ── REWRITE ──────────────────────────────────────────────────────────────────────────────────────────────────
const SAFE_LIT = /^[A-Za-z0-9._\/@:+,=%^-]+$/;
const SHELL_SPECIAL_VARS = new Set(["PATH", "IFS", "CDPATH", "HOME", "ENV", "BASH_ENV", "SHELLOPTS", "BASHOPTS", "GLOBIGNORE", "PS4", "PROMPT_COMMAND", "OLDPWD", "PWD", "TMPDIR", "LANG", "POSIXLY_CORRECT", "TIMEFORMAT", "HISTFILE", "MAILPATH", "OPTIND", "OPTARG", "FUNCNEST", "EXECIGNORE", "FIGNORE", "HOSTFILE", "INPUTRC", "TERM", "SHELL"]);
const litValue = (raw) => {
  // NAME=값 의 값: 따옴표 없는 안전 글자, 또는 같은 글자만 든 '...'·"..."
  let v = raw;
  if (/^'[^']*'$/.test(v)) v = v.slice(1, -1);
  else if (/^"[^"$`\\]*"$/.test(v)) v = v.slice(1, -1);
  return SAFE_LIT.test(v) ? v : null;
};
// 변수 참조($N ${N} "$N" "${N}")를 값으로 바꾼다. 작은따옴표 안은 그대로 둔다. 값은 SAFE_LIT라 단어 분리·글롭이 없다.
function substVars(src, vars) {
  let out = "", q = null;
  for (let i = 0; i < src.length; ) {
    const c = src[i];
    if (q === "'") { out += c; if (c === "'") q = null; i++; continue; }
    if (c === "\\") { out += src.slice(i, i + 2); i += 2; continue; }
    if (c === '"') { q = q === '"' ? null : '"'; out += c; i++; continue; }
    if (c === "'" && q === null) { q = "'"; out += c; i++; continue; }
    if (c === "$") {
      const m = /^\$(?:\{([A-Za-z_][A-Za-z0-9_]*)\}|([A-Za-z_][A-Za-z0-9_]*))/.exec(src.slice(i));
      const name = m && (m[1] ?? m[2]);
      if (name && Object.hasOwn(vars, name)) { out += vars[name]; i += m[0].length; continue; }
    }
    out += c; i++;
  }
  return out;
}
// 홈 폴더 값(Windows Git Bash에서 HOME이 없으면 USERPROFILE을 / 경로로). SAFE_LIT가 아니면 null(펼치지 않는다).
export function homeLiteral(env = process.env, platform = process.platform) {
  let h = env.HOME || (platform === "win32" ? env.USERPROFILE : "");
  if (!h) return null;
  if (platform === "win32") h = h.replace(/\\/g, "/");
  h = h.replace(/\/+$/, "");
  return h && SAFE_LIT.test(h) ? h : null;
}
// $HOME·${HOME}(작은따옴표 밖)과 따옴표 밖 단어 맨 앞의 ~(뒤가 / 또는 단어 끝)를 값으로 바꾼다. ~user 형태는 그대로 둔다.
export function expandHome(src, home) {
  let out = "", q = null;
  for (let i = 0; i < src.length; ) {
    const c = src[i];
    if (q === "'") { out += c; if (c === "'") q = null; i++; continue; }
    if (c === "\\") { out += src.slice(i, i + 2); i += 2; continue; }
    if (c === '"') { q = q === '"' ? null : '"'; out += c; i++; continue; }
    if (c === "'" && q === null) { q = "'"; out += c; i++; continue; }
    if (c === "$") {
      const m = /^\$(?:\{HOME\}|HOME(?![A-Za-z0-9_]))/.exec(src.slice(i));
      if (m) { out += home; i += m[0].length; continue; }
    }
    if (c === "~" && q === null && (i === 0 || /[\s;|&(<>]/.test(src[i - 1])) && (i + 1 === src.length || /[\s/;|&)<>]/.test(src[i + 1]))) { out += home; i++; continue; }
    out += c; i++;
  }
  return out;
}
const splitTop = (src) => {
  // 맨 앞의 문장 하나와 나머지(; && 줄바꿈 기준, 따옴표 밖). 반환 [첫 문장, 구분자, 나머지] 또는 null
  let q = null;
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (q === "'") { if (c === "'") q = null; continue; }
    if (c === "\\") { i++; continue; }
    if (q === '"') { if (c === '"') q = null; continue; }
    if (c === "'" || c === '"') { q = c; continue; }
    if (c === ";" || c === "\n") return [src.slice(0, i), c, src.slice(i + 1)];
    if (c === "&" && src[i + 1] === "&") return [src.slice(0, i), "&&", src.slice(i + 2)];
    if (c === "|" || c === "&" || c === "(" || c === ")" || c === "`" || c === "<" || c === ">") return null;
  }
  return null;
};
// 반환: { command, notes[] } 또는 null(다시 쓸 것 없음·불가)
export function rewriteShell(command, ctx = {}) {
  let cmd = String(command);
  const notes = [];
  if (cmd.length > 8000 || hasUnquoted(cmd, "<<")) return null;
  // 1) Node 24 PATH 설정 접두어: 세션 초기화가 PATH를 이미 맞춘다(클라우드). 로컬 Windows Git Bash에는 /opt/node24가 없다.
  for (let k = 0; k < 3; k++) {
    const m = /^\s*(?:export\s+)?PATH=("?)\/opt\/node24\/bin:\$(?:PATH|\{PATH\})\1\s*(?:&&|;|\n)\s*/.exec(cmd);
    if (!m) break;
    cmd = cmd.slice(m[0].length); notes.push("PATH 설정 제거(세션이 Node 24를 이미 씀)");
  }
  // 2) 앞쪽의 단순 변수 대입(NAME=값; …): 셸 변수는 다음 셸 호출로 이어지지 않으므로(export 아님) 값을 펼치고 대입을 지운다.
  const vars = {};
  for (let k = 0; k < 8; k++) {
    const sp = splitTop(cmd);
    if (!sp) break;
    const m = /^\s*([A-Za-z_][A-Za-z0-9_]*)=(\S*)\s*$/.exec(sp[0]);
    if (!m) break;
    const [, name, raw] = m;
    if (SHELL_SPECIAL_VARS.has(name) || /^(BASH|LC|HIST|COMP|READLINE)_/.test(name) || /^LC_/.test(name) || Object.hasOwn(vars, name)) return null;
    const v = litValue(raw);
    if (v === null) return null;
    vars[name] = v; cmd = sp[2].replace(/^\s+/, ""); notes.push(`변수 ${name} 펼침`);
  }
  if (Object.keys(vars).length) cmd = substVars(cmd, vars);
  // 2-1) 홈 폴더($HOME ${HOME} 단어 앞 ~/): PowerShell의 $HOME·$env:USERPROFILE과 같은 정책(2026-12-23 출시 오탐). 값은 훅 프로세스의
  // 환경(같은 사용자)이고 안전 글자일 때만. 명령 안에 HOME을 바꿀 수 있는 글자(HOME=, read HOME, declare … HOME 등)가 있으면 펼치지 않는다.
  const home = homeLiteral();
  if (home && !/\bHOME\b/.test(cmd.replace(/\$\{HOME\}|\$HOME\b/g, ""))) {
    const e = expandHome(cmd, home);
    if (e !== cmd) { cmd = e; notes.push("홈 폴더 경로 펼침"); }
  }
  // 3) 반복문 하나(for V in 단어…; do 본문; done)를 펼친다: 본문을 단어마다 ;로 이어 붙인다(종료 코드: 마지막 반복과 같음).
  const fm = /^\s*for\s+([A-Za-z_][A-Za-z0-9_]*)\s+in\s+([^;\n]*?)\s*(?:;|\n)\s*do\s+([\s\S]*?)\s*;?\s*\n?\s*done\s*$/.exec(cmd);
  if (fm) {
    const [, v, list, body0] = fm;
    if (SHELL_SPECIAL_VARS.has(v)) return null;
    const items = list.trim().split(/\s+/).filter(Boolean).map(litValue);
    if (!items.length || items.length > 50 || items.some((x) => x === null)) return null;
    const body = body0.replace(/\n+/g, "; ").replace(/;\s*$/, "").trim();
    if (!body || /\b(for|while|until|do|done|break|continue|return|exit|function|select|case)\b/.test(body.replace(/'[^']*'|"[^"]*"/g, ""))) return null;
    cmd = items.map((it) => substVars(body, { [v]: it })).join("; ");
    notes.push(`반복문 ${items.length}회 펼침`);
  }
  // 4) 대상 없는 Push: 현재 claude/* 브랜치를 origin의 같은 이름으로 명시한다(upstream이 vercel이어도 vercel로 가지 않게).
  const pm = /^\s*git\s+push((?:\s+(?:-u|--set-upstream))?)(?:\s+origin(?:\s+(?:HEAD|@))?)?\s*$/.exec(cmd);
  if (pm) {
    const b = ctx.branch !== undefined ? ctx.branch : currentBranch(ctx.cwd);
    if (!b || !/^claude\/[A-Za-z0-9._\/-]+$/.test(b) || b.includes("..")) return null;
    cmd = `git push -u origin ${b}`; notes.push("Push 대상을 현재 작업 브랜치로 명시");
  }
  if (!notes.length || cmd === command) return null;
  return { command: cmd, notes };
}

// 판정 실패 안전망(fail-closed, 2026-12-23 사고): 판정을 내지 못한 명령(none)에 운영 DB·배포·롤백·배포 기록 실행 흔적이 있으면
// 확인으로 올린다. 허용(검색어에 같은 글자가 든 Select-String·rg 등)과 거부·확인은 그대로 둔다.
export const HIGH_RISK_RE = /operations:production|approved-operation\.mjs|deployments:record|deployments[\\/](rollback|record)\.mjs|deployments[\\/]deploy\.mjs\b[^\n;|&]*\bproduction\b|release-stage5\.mjs[^\n;|&]*\bmigrate\b|prisma[^\n;|&]*\b(migrate\s+(deploy|reset|resolve)|db\s+(push|execute))\b|\bvercel\b[^\n;|&]*(--prod\b|\bpromote\b|\brollback\b)/i;
export function failClosed(r, command) {
  if (r && r.decision) return r;
  return HIGH_RISK_RE.test(String(command)) ? D("ask", "운영 DB·배포·롤백 명령으로 보이지만 형태를 판정하지 못했다(판정하지 못하면 확인)") : r;
}
// 위험 탐지 + 다시 쓰기 + 엄격 허용 목록. 반환 { decision, reason, rewritten? }
export function decideFull(command, ctx = {}) {
  return failClosed(decideFullInner(command, ctx), command);
}
function decideFullInner(command, ctx = {}) {
  const d = decide(command, ctx);
  if (d.decision === "deny" || d.decision === "ask" || d.decision === "allow") return d;
  let rw = null;
  try { rw = rewriteShell(command, ctx); } catch { rw = null; }
  if (!rw) return d;
  const d2 = decide(rw.command, ctx);
  if (d2.decision === "allow") return { decision: "allow", reason: `다시 쓰기(${rw.notes.join(", ")}) → ${d2.reason}`, rewritten: rw.command };
  if (d2.decision === "deny" || d2.decision === "ask") return { ...d2, reason: `${d2.reason} (펼친 명령 기준: ${rw.notes.join(", ")})` };
  return d;
}

// ── PowerShell(Windows 기본 셸 도구) ─────────────────────────────────────────────────────────────────────────
// 제한된 문법만 받는다: 단순 명령, ; && || 줄바꿈 | 와 > >> 2> 2>&1 (대상 $null 허용). 변수·하위 식·스크립트 블록·
// 배열·스플래팅·호출 연산자·중지 구문(--%)·역따옴표·와일드카드·유니코드 따옴표/대시가 있으면 해석하지 않는다.
// 해석한 명령은 bash 단어로 옮겨 위 엔진으로 판정한다(작은따옴표로 감싸 글자 그대로). 해석하지 못하면 위험 신호만 본다.
// (2026-12-23) 예외: 알려진 경로 변수(psVarAt)는 값으로 펼치고, 쉼표 목록·와일드카드는 표시해 읽기 전용 cmdlet 판정(psInspect)에만 쓴다.
const PS_BAD_ANY = new RegExp(`[${[0x2018, 0x2019, 0x201a, 0x201b, 0x201c, 0x201d, 0x201e, 0x2013, 0x2014, 0x2015, 0xa0, 0x2028, 0x2029, 0xfeff].map((x) => String.fromCharCode(x)).join("")}]`);
// 경로만 담는 변수(2026-12-23 출시 오탐: `Get-ChildItem "$HOME\mju-lost-found-backups"`). 값은 훅 프로세스의 환경(같은 사용자)에서 읽는다.
// 비밀값이 될 수 있는 변수는 이 목록에 넣지 않는다. 값에 따옴표·$·역따옴표·제어 문자가 있으면 펼치지 않는다(해석 불가).
const PS_ENV_PATH_VARS = new Set(["userprofile", "localappdata", "appdata", "programfiles", "programfiles(x86)", "programw6432", "programdata", "temp", "tmp", "systemroot", "windir", "home"]);
export function psVarAt(src, i, inDq) {
  const rest = src.slice(i);
  let m = /^\$\{env:([A-Za-z_][A-Za-z0-9_()]*)\}/i.exec(rest), name, isEnv = true;
  if (m) name = m[1];
  else { m = /^\$(env:)?([A-Za-z_][A-Za-z0-9_]*)/i.exec(rest); if (!m) return null; isEnv = !!m[1]; name = m[2]; }
  const end = i + m[0].length;
  const next = src[end] ?? "";
  // `$HOME:x`(범위 한정자처럼 읽힘), 따옴표 밖 `$HOME.Length`·`$HOME[0]`·`$HOME(`(멤버·색인)은 값이 아니다.
  if (next === ":" || (!inDq && ".[(".includes(next) && next !== "")) return null;
  let value;
  if (isEnv) { if (!PS_ENV_PATH_VARS.has(name.toLowerCase())) return null; value = process.env[name]; }
  else { if (name.toLowerCase() !== "home") return null; value = process.platform === "win32" ? process.env.USERPROFILE : process.env.HOME; }
  if (typeof value !== "string" || !value || /[\0-\x1f'"`$]/.test(value)) return null;
  return { value, end };
}
export function psTokenize(src) {
  const fail = (why) => ({ ok: false, why });
  if (PS_BAD_ANY.test(src)) return fail("유니코드 따옴표·대시");
  // 중지 구문(--%)은 따옴표 안('--%' "--%")에서도 동작해 뒤를 글자 그대로 넘기고 %VAR%를 펼친다(실제 pwsh 7.7.1, 2026-12-12 독립 검증).
  if (src.includes("--%")) return fail("중지 구문(--%)");
  const stmts = [];            // [{ op: null|';'|'&&'|'||', pipe: [{ tokens:[{v,q}], redirs:[{op, target}] }] }]
  let pipe = [], cur = { tokens: [], redirs: [] }, op = null;
  const endCmd = () => { if (cur.tokens.length || cur.redirs.length) pipe.push(cur); cur = { tokens: [], redirs: [] }; };
  const endStmt = (nextOp) => { endCmd(); if (pipe.length) { stmts.push({ op, pipe }); op = nextOp; } else if (stmts.length && nextOp !== ";") return false; pipe = []; return true; };
  let i = 0;
  const readWord = () => {
    // 반환 { v, q } 또는 null(거부)
    const c = src[i];
    if (c === "'") {
      let v = "";
      for (i++; i < src.length; i++) {
        if (src[i] === "'") {
          if (src[i + 1] === "'") { v += "'"; i++; continue; }
          i++;
          // 닫는 따옴표 뒤에 글자가 붙으면(PowerShell은 이어 붙이거나 나눔) 해석하지 않는다. 큰따옴표가 든 인자는 Windows PowerShell 5.1이 망가뜨린다.
          if (i < src.length && !" \t\r\n;|&>,".includes(src[i])) return null;
          return v && !v.includes('"') ? { v, q: true } : null;
        }
        v += src[i];
      }
      return null;
    }
    if (c === '"') {
      // 큰따옴표 안: 알려진 경로 변수(psVarAt)만 펼친다. 하위 식 $( )·그 밖의 변수·역따옴표 이스케이프는 해석하지 않는다.
      let v = "";
      for (i++; i < src.length && src[i] !== '"'; i++) {
        const d = src[i];
        if (d === "`") return null;
        if (d === "$") { const e = psVarAt(src, i, true); if (!e) return null; v += e.value; i = e.end - 1; continue; }
        v += d;
      }
      if (i >= src.length) return null;
      i++;
      if (!v || v.includes('"')) return null;
      if (i < src.length && !" \t\r\n;|&>,".includes(src[i])) return null;
      return { v, q: true };
    }
    let v = "", wild = false;
    for (; i < src.length; i++) {
      const d = src[i];
      if (" \t\r\n;|>,".includes(d)) break;
      if (d === "&") { if (src[i + 1] === "&") break; return null; }
      if (d === "$") { const e = psVarAt(src, i, false); if (!e) return null; v += e.value; i = e.end - 1; continue; }
      // 와일드카드는 표시만 한다: 셸 명령으로 옮길 때(psCommandToBash)는 받지 않고, 읽기 전용 cmdlet 판정(psInspect)이 실제 대상을 펼쳐 본다.
      if (d === "*" || d === "?") { wild = true; v += d; continue; }
      if ("`(){}[]<'\"".includes(d)) return null;
      if (d === "@" && v === "") return null;
      if (d === "#" && v === "") return null;
      v += d;
    }
    if (!v || v === "--%" || v.startsWith("~")) return null;
    // 대시로 시작하는 맨 단어 안의 . : 는 PowerShell 버전에 따라 인자가 갈라진다(예: --config=a.json → --config=a .json)
    if (v.startsWith("-") && /[.:]/.test(v)) return null;
    return wild ? { v, q: false, wild } : { v, q: false };
  };
  while (i < src.length) {
    const c = src[i];
    if (c === " " || c === "\t" || c === "\r") { i++; continue; }
    if (c === "\n" || c === ";") { if (!endStmt(";")) return fail("빈 문장"); i++; continue; }
    if (c === "&" && src[i + 1] === "&") { if (!cur.tokens.length && !pipe.length) return fail("&&"); endStmt("&&"); i += 2; continue; }
    if (c === "|" && src[i + 1] === "|") { if (!cur.tokens.length && !pipe.length) return fail("||"); endStmt("||"); i += 2; continue; }
    if (c === "|") { if (!cur.tokens.length) return fail("빈 파이프"); endCmd(); i++; continue; }
    // 리다이렉션: > >> 2> 2>> 2>&1 *> (대상 $null 은 버림)
    const rm = /^([12*]?)(>>?)(&1)?/.exec(src.slice(i));
    if (rm && rm[0].length && (c === ">" || /[12*]/.test(c) && src[i + 1] === ">" && (!cur.tokens.length || /[\s]/.test(src[i - 1] ?? " ")))) {
      i += rm[0].length;
      const fd = rm[1] === "*" ? "*" : rm[1] || "1";
      if (rm[3]) { if (fd !== "2" && fd !== "*") return fail("리다이렉션"); cur.redirs.push({ op: "2>&1" }); continue; }
      while (src[i] === " " || src[i] === "\t") i++;
      let target;
      if (src.startsWith("$null", i) && (i + 5 >= src.length || " \t\r\n;|".includes(src[i + 5]))) { target = "/dev/null"; i += 5; }
      else { const w = readWord(); if (!w || w.wild) return fail("리다이렉션 대상"); target = w.v; }
      if (fd === "*") return fail("*> 리다이렉션");
      const rop = (fd === "2" ? "2" : "") + rm[2];
      if (cur.redirs.some((r) => (r.op === "2>&1" ? "2" : r.op.startsWith("2") ? "2" : "1") === (fd === "2" ? "2" : "1"))) return fail("같은 스트림을 두 번 리다이렉션");
      cur.redirs.push({ op: rop, target });
      continue;
    }
    // 쉼표: 배열 인자(`Select-Object Name, Length`). 구분 표시로만 남기고, 셸 명령으로 옮길 때는 받지 않는다.
    if (c === ",") { if (!cur.tokens.length || cur.tokens[cur.tokens.length - 1].sep) return fail("쉼표"); cur.tokens.push({ v: ",", q: false, sep: true }); i++; continue; }
    const w = readWord();
    if (!w) return fail("해석할 수 없는 단어");
    cur.tokens.push(w);
  }
  endStmt(null);
  if (!stmts.length) return fail("빈 명령");
  return { ok: true, stmts };
}

const bq = (s) => `'${String(s).replace(/'/g, "'\\''")}'`;
const PS_NATIVE = new Set(["git", "gh", "node", "npm", "npx", "vercel", "jq", "rg", "mju-run"]);
const PS_CMD_SHIM = new Set(["npm", "npx", "vercel", "mju-run"]); // Windows에서 .cmd 묶음 → cmd.exe가 인자의 % ^ & | < > ! 를 다시 해석한다
const CMD_SAFE = /^[A-Za-z0-9._\/:=@,+\\~-]+$/;
const psParams = (toks, spec) => {
  // PowerShell 매개변수(대소문자 무시, 정확한 이름만). spec: { switches:[], values:[] }. 반환 { sw:Set, val:{}, pos:[] } 또는 null
  const sw = new Set(), val = {}, pos = [];
  for (let k = 0; k < toks.length; k++) {
    const t = toks[k];
    if (!t.q && /^-[A-Za-z]/.test(t.v)) {
      const n = t.v.slice(1).toLowerCase();
      if (spec.switches?.includes(n)) { sw.add(n); continue; }
      if (spec.values?.includes(n)) { const nx = toks[++k]; if (!nx) return null; val[n] = nx.v; continue; }
      return null;
    }
    pos.push(t.v);
  }
  return { sw, val, pos };
};
const PS_ALIAS = { gc: "get-content", cat: "get-content", type: "get-content", gci: "get-childitem", ls: "get-childitem", dir: "get-childitem", sls: "select-string", pwd: "get-location", gl: "get-location", echo: "write-output", write: "write-output", cd: "set-location", sl: "set-location", chdir: "set-location", gcm: "get-command", select: "select-object", sort: "sort-object", measure: "measure-object", gi: "get-item", rvpa: "resolve-path", mi: "move-item", move: "move-item", mv: "move-item", cpi: "copy-item", copy: "copy-item", cp: "copy-item" };
// cmdlet 경로 인자: 와일드카드(cmdlet이 직접 펼침)와 PowerShell 드라이브·공급자 경로(env: HKLM: cert: variable: 등, a::b)는 받지 않는다.
// 한 글자 드라이브(C:\…)만 파일 시스템 경로로 본다.
const PATHY = (p) => !/[*?[\]]/.test(p) && !/^[A-Za-z][A-Za-z0-9_.-]+:/.test(p) && !p.includes("::");
// 명령 하나(첫 단어 + 인자)를 bash 단어열로. 파이프 뒤(stdin 필터)는 filter=true. 반환 문자열 또는 null.
function psCommandToBash(tokens, filter) {
  if (tokens.some((t) => t.sep || t.wild)) return null;
  const head = tokens[0].v.replace(/\.exe$/i, "");
  const lower = head.toLowerCase();
  const args = tokens.slice(1);
  if (PS_NATIVE.has(lower) && !tokens[0].q) {
    if (PS_CMD_SHIM.has(lower) && args.some((t) => !CMD_SAFE.test(t.v))) return null;
    return [lower, ...args.map((t) => bq(t.v))].join(" ");
  }
  const cmdlet = PS_ALIAS[lower] ?? lower;
  let o;
  switch (cmdlet) {
    case "get-content":
      if (filter) return null;
      o = psParams(args, { switches: ["raw"], values: ["path", "literalpath", "totalcount", "head", "first", "tail", "last", "encoding"] });
      if (!o) return null;
      { const p = o.val.path ?? o.val.literalpath ?? o.pos[0]; if (!p || o.pos.length > (o.val.path || o.val.literalpath ? 0 : 1) || !PATHY(p)) return null;
        const n = o.val.totalcount ?? o.val.head ?? o.val.first, t = o.val.tail ?? o.val.last;
        if (n !== undefined && t !== undefined) return null;
        if ([n, t].some((x) => x !== undefined && !/^\d+$/.test(x))) return null;
        return n !== undefined ? `head -n ${n} ${bq(p)}` : t !== undefined ? `tail -n ${t} ${bq(p)}` : `cat ${bq(p)}`; }
    case "get-childitem":
      if (filter) return null;
      o = psParams(args, { switches: ["recurse", "force", "name", "file", "directory"], values: ["path", "literalpath", "filter", "depth"] });
      if (!o || o.pos.length > 1) return null;
      { const p = o.val.path ?? o.val.literalpath ?? o.pos[0] ?? "."; if (!PATHY(p)) return null;
        if (o.val.depth !== undefined && !/^\d+$/.test(o.val.depth)) return null;
        if (o.sw.has("recurse") || o.val.filter !== undefined || o.val.depth !== undefined) {
          const parts = ["find", bq(p)];
          if (o.val.depth !== undefined) parts.push("-maxdepth", String(Number(o.val.depth) + 1));
          else if (!o.sw.has("recurse")) parts.push("-maxdepth", "1");
          if (o.sw.has("file")) parts.push("-type", "f"); else if (o.sw.has("directory")) parts.push("-type", "d");
          if (o.val.filter !== undefined) parts.push("-name", bq(o.val.filter));
          return parts.join(" ");
        }
        return `ls -la ${bq(p)}`; }
    case "select-string":
      o = psParams(args, { switches: ["simplematch", "casesensitive", "notmatch", "list", "quiet"], values: ["pattern", "path", "literalpath"] });
      if (!o) return null;
      { const pat = o.val.pattern ?? o.pos[0]; const files = [o.val.path ?? o.val.literalpath ?? o.pos[o.val.pattern ? 0 : 1]].filter(Boolean);
        if (pat === undefined || o.pos.length > (o.val.pattern ? 0 : 1) + (o.val.path || o.val.literalpath ? 0 : 1)) return null;
        if (filter ? files.length : !files.length) return null;
        if (!files.every(PATHY)) return null;
        const fl = [o.sw.has("casesensitive") ? "" : "-i", o.sw.has("simplematch") ? "-F" : "-E", o.sw.has("notmatch") ? "-v" : "", o.sw.has("list") ? "-l" : "", o.sw.has("quiet") ? "-q" : ""].filter(Boolean);
        return ["grep", ...fl, "-e", bq(pat), ...files.map(bq)].join(" "); }
    case "test-path":
      if (filter) return null;
      o = psParams(args, { values: ["path", "literalpath", "pathtype"] });
      if (!o) return null;
      { const p = o.val.path ?? o.val.literalpath ?? o.pos[0]; if (!p || o.pos.length > 1 || !PATHY(p)) return null; return `test -e ${bq(p)}`; }
    case "get-item":
      if (filter) return null;
      o = psParams(args, { values: ["path", "literalpath"] });
      if (!o) return null;
      { const p = o.val.path ?? o.val.literalpath ?? o.pos[0]; if (!p || o.pos.length > 1 || !PATHY(p)) return null; return `stat ${bq(p)}`; }
    case "get-location": return filter || args.length ? null : "pwd";
    case "write-output": case "write-host": return filter ? null : ["echo", ...args.map((t) => bq(t.v))].join(" ");
    case "set-location":
      if (filter) return null;
      o = psParams(args, { values: ["path", "literalpath"] });
      if (!o) return null;
      { const p = o.val.path ?? o.val.literalpath ?? o.pos[0]; if (!p || o.pos.length > 1 || !PATHY(p)) return null; return `cd ${bq(p)}`; }
    case "get-command": return !filter && args.length === 1 && !args[0].v.startsWith("-") ? `which ${bq(args[0].v)}` : null;
    case "resolve-path": return !filter && args.length === 1 && PATHY(args[0].v) ? `realpath ${bq(args[0].v)}` : null;
    // 파일 이동·복사(2026-12-23 실제 사례: 점검 스크립트를 저장소 밖으로 옮김): mv·cp로 옮겨 Bash와 같은 쓰기 규칙(보호 경로·작업 루트)으로 판정.
    // -Force(덮어쓰기·숨김 파일)·-Recurse·와일드카드는 받지 않는다. Move-Item은 대상이 있으면 실패하므로 mv -n(덮어쓰지 않음)으로 옮긴다.
    case "move-item": case "copy-item":
      if (filter) return null;
      o = psParams(args, { values: ["path", "literalpath", "destination"] });
      if (!o) return null;
      { const src = o.val.path ?? o.val.literalpath ?? o.pos[0], dst = o.val.destination ?? (o.val.path || o.val.literalpath ? o.pos[0] : o.pos[1]);
        if (!src || !dst || o.pos.length > (o.val.path || o.val.literalpath ? 0 : 1) + (o.val.destination ? 0 : 1) || !PATHY(src) || !PATHY(dst) || /^-/.test(src) || /^-/.test(dst)) return null;
        return `${cmdlet === "move-item" ? "mv" : "cp"} -n ${bq(src)} ${bq(dst)}`; }
    case "get-filehash":
      if (filter) return null;
      o = psParams(args, { values: ["path", "literalpath", "algorithm"] });
      if (!o) return null;
      { const p = o.val.path ?? o.val.literalpath ?? o.pos[0]; const alg = (o.val.algorithm ?? "sha256").toLowerCase();
        if (!p || o.pos.length > 1 || !PATHY(p) || !["sha256", "sha1", "md5"].includes(alg)) return null; return `${alg}sum ${bq(p)}`; }
    case "select-object":
      if (!filter) return null;
      o = psParams(args, { values: ["first", "last"] });
      if (!o || o.pos.length) return null;
      if (o.val.first !== undefined && /^\d+$/.test(o.val.first) && o.val.last === undefined) return `head -n ${o.val.first}`;
      if (o.val.last !== undefined && /^\d+$/.test(o.val.last) && o.val.first === undefined) return `tail -n ${o.val.last}`;
      return null;
    case "sort-object": return filter && args.length === 0 ? "sort" : null;
    case "measure-object": return filter && (args.length === 0 || args.length === 1 && /^-line$/i.test(args[0].v)) ? "wc -l" : null;
    case "out-null": return filter && args.length === 0 ? "cat > /dev/null" : null;
    case "out-string": case "format-table": case "format-list": return filter && args.length === 0 ? "cat" : null;
    default: return null;
  }
}
// 문장 하나(파이프)를 bash 문자열로. 해석할 수 없으면 null.
function psStmtToBash(s) {
  const cmds = [];
  for (let k = 0; k < s.pipe.length; k++) {
    const c = s.pipe[k];
    if (!c.tokens.length) return null;
    const b = psCommandToBash(c.tokens, k > 0);
    if (b === null) return null;
    const rd = c.redirs.map((r) => (r.op === "2>&1" ? "2>&1" : `${r.op} ${r.target === "/dev/null" ? "/dev/null" : bq(r.target)}`));
    cmds.push([b, ...rd].join(" "));
  }
  return cmds.join(" | ");
}
// PowerShell 명령 전체를 bash 문자열로(엄격). 해석할 수 없으면 null.
export function psToBash(src) {
  const t = psTokenize(String(src));
  if (!t.ok) return null;
  const parts = [];
  for (const s of t.stmts) {
    const b = psStmtToBash(s);
    if (b === null) return null;
    parts.push(`${s.op && s.op !== ";" ? ` ${s.op} ` : parts.length ? " ; " : ""}${b}`);
  }
  return parts.join("");
}

// ── 읽기 전용 cmdlet 판정(2026-12-23 Production 출시 오탐) ───────────────────────────────────────────────────
// 셸 명령으로 옮길 수 없는 PowerShell 조회(실행 파일 경로·서명·버전, 프로세스·서비스·예약 작업, 파일 목록, 와일드카드 검색)를
// 명령 이름이 아니라 실제 동작과 인자로 판정한다. 아래 명세 안이면 allow, 내용을 읽는 범위에 비밀 파일이 있으면 deny,
// 그 밖은 null(다음 층: 위험 신호만 보고 나머지는 사람·분류기). 검색어·인자 글자(backup·pg_dump·deploy)는 판정에 쓰지 않는다.
//   · 첫 명령: 출력만 하는 조회 cmdlet. 매개변수는 정확한 이름만(축약 불가), 경로는 파일 시스템 경로만(공급자 경로 env:·HKLM:·
//     cert:·variable:, UNC 네트워크 경로, ~ 제외).
//   · 이름·크기·시각·해시·서명만 보는 조회는 작업 루트 밖도 받는다(Bash ls·stat·sha256sum과 같은 checkRead meta).
//     비밀 파일(.env)·인증 정보 저장소(.ssh, GitHub CLI, com.vercel.cli, DPAPI)는 받지 않는다.
//   · 내용을 읽는 조회(Get-Content, Select-String, Get-ChildItem … | Select-String)는 Bash 읽기와 같이 작업 루트 안이고 비밀 파일이
//     아니어야 한다. 와일드카드·재귀 범위는 실제로 펼쳐 본다(PowerShell `*`는 점 파일도 잡는다).
//   · 뒤 필터: 객체를 고르고 모양만 바꾸는 것. 속성 이름은 단순 이름만(와일드카드·스크립트 블록·계산 속성 제외)이고 환경 변수를
//     담을 수 있는 속성(StartInfo·Environment…)은 받지 않는다. ForEach-Object는 메서드를 부를 수 있어(Delete 등) 정한 속성만.
//   · 앞뒤의 다른 문장(git status 등)은 셸 명령으로 옮겨 같은 엔진이 allow를 내야 한다. 작업 폴더를 바꾸는 문장은 받지 않는다.
const PS_NAME = /^[A-Za-z0-9_.*?-]{1,128}$/;
const PS_LABEL = /^[A-Za-z0-9_.*? -]{1,128}$/;
const PS_PROP = /^[A-Za-z][A-Za-z0-9_]{0,63}$/;
const PS_BAD_PROP = /env|startinfo/i;
// 출력 쪽(Select·Format·Sort·Group·Measure·ForEach·-ExpandProperty·-Property)에서는 명령줄도 받지 않는다: 예약 백업의 pg_dump처럼
// 접속 문자열(비밀번호)을 인자로 받는 프로세스가 있다(2026-12-23 PR #164 심층 검증 차단 1). Where-Object 조건 안에서는 고르기만 하므로 받는다.
const PS_OUT_BAD_PROP = /env|startinfo|commandline|pathname/i;
const PS_EA = /^(silentlycontinue|stop|continue|ignore|0)$/i;
const PS_FOREACH_PROPS = new Set(["name", "fullname", "basename", "extension", "directoryname", "length", "mode", "lastwritetime", "creationtime", "source", "path", "definition", "version", "fileversion", "productversion", "versioninfo", "id", "processname", "starttime", "status", "statusmessage", "signercertificate", "subject", "issuer", "thumbprint", "notafter", "hash", "algorithm", "displayname", "state", "taskname", "taskpath", "lastruntime", "lastruntaskresult", "nextruntime", "processid", "parentprocessid", "executablepath", "creationdate"]);
const PS_WHERE_OPS = new Set(["-eq", "-ne", "-like", "-notlike", "-match", "-notmatch", "-gt", "-ge", "-lt", "-le", "-contains", "-notcontains", "-in", "-notin", "-ieq", "-ilike", "-imatch", "-ceq", "-clike", "-cmatch"]);
const PS_RO_ALIAS = { gcm: "get-command", gci: "get-childitem", ls: "get-childitem", dir: "get-childitem", gi: "get-item", gc: "get-content", cat: "get-content", type: "get-content", sls: "select-string", select: "select-object", ft: "format-table", fl: "format-list", fw: "format-wide", sort: "sort-object", where: "where-object", "?": "where-object", foreach: "foreach-object", "%": "foreach-object", measure: "measure-object", group: "group-object", gps: "get-process", ps: "get-process", gsv: "get-service", gcim: "get-ciminstance", gwmi: "get-wmiobject" };
const PS_SOURCES = new Set(["get-command", "where.exe", "get-childitem", "get-item", "test-path", "get-filehash", "get-authenticodesignature", "get-process", "get-service", "get-scheduledtask", "get-scheduledtaskinfo", "get-date", "get-content", "select-string", "get-ciminstance", "get-wmiobject"]);
const PS_PROC_SOURCES = new Set(["get-process", "get-ciminstance", "get-wmiobject", "get-service"]);
const psCmdName = (t) => { const n = t.v.toLowerCase(); return PS_RO_ALIAS[n] ?? n; };
// 매개변수: 토큰 → { sw:Set, val:{이름:[토큰…]}, pos:[[토큰…]…] } 또는 null. 값·위치 인자는 쉼표 목록일 수 있다. -ErrorAction은 공통.
function psArgs(tokens, spec) {
  const sw = new Set(), val = {}, pos = [];
  const sws = new Set(spec.sw ?? []), vals = new Set([...(spec.val ?? []), "erroraction", "ea"]);
  const list = (k) => { const out = []; for (;;) { const t = tokens[k]; if (!t || t.sep || (!t.q && /^-[A-Za-z]/.test(t.v))) return null; out.push(t); k++; if (tokens[k]?.sep) { k++; continue; } return [out, k]; } };
  for (let k = 0; k < tokens.length; ) {
    const t = tokens[k];
    if (t.sep) return null;
    if (!t.q && /^-[A-Za-z]/.test(t.v)) {
      const n = t.v.slice(1).toLowerCase();
      if (sws.has(n) && !sw.has(n)) { sw.add(n); k++; continue; }
      if (vals.has(n) && !Object.hasOwn(val, n)) { const r = list(k + 1); if (!r) return null; val[n] = r[0]; k = r[1]; continue; }
      return null;
    }
    const r = list(k);
    if (!r) return null;
    pos.push(r[0]); k = r[1];
  }
  for (const n of ["erroraction", "ea"]) if (val[n] && !(val[n].length === 1 && PS_EA.test(val[n][0].v))) return null;
  if (val.erroraction && val.ea) return null;
  return { sw, val, pos };
}
const psFsPathOk = (v) => typeof v === "string" && v.length > 0 && v.length < 1024 && !/[\0\r\n]/.test(v) && !isNetworkPath(v) && !/^[A-Za-z][A-Za-z0-9_.-]+:/.test(v) && !v.includes("::") && !v.startsWith("~");
const psAbs = (ctx, v) => P.resolve(nativePath(ctx.cwd || process.cwd()), nativePath(process.platform === "win32" ? v : v.replace(/\\/g, "/")));
const psHasWild = (v) => /[*?[\]]/.test(v);
function psWildRegex(pat) {
  let re = "";
  for (let i = 0; i < pat.length; i++) {
    const c = pat[i];
    if (c === "*") re += ".*";
    else if (c === "?") re += ".";
    else if (c === "[") { const k = pat.indexOf("]", i + 1); if (k < 0) return null; const body = pat.slice(i + 1, k); if (!/^[A-Za-z0-9-]+$/.test(body)) return null; re += `[${body}]`; i = k; }
    else if (c === "]") return null;
    else re += c.replace(/[.+^${}()|\\/]/g, "\\$&");
  }
  return new RegExp(`^${re}$`, "is");
}
// 마지막 경로 구성 요소의 와일드카드만 펼친다(대소문자 무시, 점 파일 포함: PowerShell 규칙보다 넓게 잡아 보수적). 펼칠 수 없으면 null.
function psExpand(ctx, v) {
  const abs = psAbs(ctx, v);
  const dir = P.dirname(abs), base = P.basename(abs);
  if (psHasWild(dir)) return null;
  const re = psWildRegex(base);
  if (!re) return null;
  let ents;
  try { ents = readdirSync(dir); } catch { return []; }
  if (ents.length > 5000) return null;
  return ents.filter((e) => re.test(e)).map((e) => P.join(dir, e));
}
const psTargets = (ctx, t, literal) => (!literal && psHasWild(t.v) ? psExpand(ctx, t.v) : [psAbs(ctx, t.v)]);
// 이름·시각·해시·서명 조회 대상
function psMetaOk(ctx, t, literal) {
  if (!psFsPathOk(t.v)) return false;
  const targets = psTargets(ctx, t, literal);
  if (!targets) return false;
  if (!literal && psHasWild(t.v) && checkRead(P.dirname(psAbs(ctx, t.v)), "PowerShell", true)) return false;
  return targets.every((p) => !checkRead(p, "PowerShell", true));
}
// 내용 읽기 대상: "ok" | "deny"(비밀 파일) | null
function psContentOk(ctx, t, literal) {
  if (!psFsPathOk(t.v)) return null;
  const targets = psTargets(ctx, t, literal);
  if (!targets) return null;
  if (!literal && psHasWild(t.v)) targets.push(P.dirname(psAbs(ctx, t.v)));
  let res = "ok";
  for (const p of targets) { const e = checkRead(p, "PowerShell"); if (e?.deny) return "deny"; if (e) res = null; }
  return res;
}
// Get-ChildItem … | Select-String: 나열되는 파일을 모두 읽는다. 재귀면 하위 폴더까지(node_modules·.git·.next는 Bash grep -r 판정과 같이 건너뜀).
function psTreeContentOk(ctx, t, { recurse, nameRe, literal }) {
  if (!psFsPathOk(t.v)) return null;
  const roots = psTargets(ctx, t, literal);
  if (!roots) return null;
  let seen = 0;
  const visit = (p, depth) => {
    if (++seen > 20000 || depth > 16) return null;
    let st;
    try { st = lstatSync(p); } catch { return "ok"; }
    if (st.isDirectory()) {
      if (depth > 0 && !recurse) return "ok";
      if (depth > 0 && ["node_modules", ".git", ".next"].includes(P.basename(p))) return "ok";
      const e = checkRead(p, "PowerShell");
      if (e) return e.deny ? "deny" : null;
      let ents;
      try { ents = readdirSync(p); } catch { return "ok"; }
      for (const n of ents) { const r = visit(P.join(p, n), depth + 1); if (r !== "ok") return r; }
      return "ok";
    }
    if (nameRe && depth > 0 && !nameRe.test(P.basename(p))) return "ok";
    const e = checkRead(p, "PowerShell");
    return e ? (e.deny ? "deny" : null) : "ok";
  };
  for (const r0 of roots) { const r = visit(r0, 0); if (r !== "ok") return r; }
  return "ok";
}
// 실행 파일(버전 조회): PATH의 이름, 또는 작업 루트 밖(설치된 프로그램)의 절대 경로. dbClientVersionOk와 같은 조건.
function psExeOk(ctx, v) {
  if (isNetworkPath(v)) return false;
  if (!/[\\/]/.test(v)) return /^[A-Za-z0-9_.-]+$/.test(v);
  if (!P.isAbsolute(nativePath(v)) || !psFsPathOk(v.replace(/^[A-Za-z]:/, ""))) return false;
  const abs = psAbs(ctx, v), real = realish(abs);
  return !inRoots(abs) && !inRoots(real) && !isNetworkPath(real);
}
const psProps = (groups) => groups.every((g) => g.every((t) => !t.wild && PS_PROP.test(t.v) && !PS_OUT_BAD_PROP.test(t.v)));
const psNum = (g) => !g || (g.length === 1 && /^\d{1,6}$/.test(g[0].v));
// 조회 cmdlet: "ok" | "deny" | null. readsDown: 뒤에 Select-String이 있어 앞 명령이 내놓은 파일 객체의 내용을 읽는다.
function psSource(ctx, name, toks, readsDown) {
  let o;
  const one = (g) => g && g.length === 1;
  const pathsOf = (o2, keys = ["path", "literalpath"]) => {
    const named = keys.filter((k) => o2.val[k]);
    if (named.length > 1 || (named.length && o2.pos.length) || o2.pos.length > 1) return null;
    return { paths: named.length ? o2.val[named[0]] : o2.pos[0] ?? null, literal: named[0] === "literalpath" };
  };
  switch (name) {
    case "get-command": {
      o = psArgs(toks, { sw: ["all", "syntax"], val: ["name", "commandtype", "module"] });
      if (!o) return null;
      const names = [...(o.val.name ?? []), ...o.pos.flat()];
      if (!names.length || !names.every((t) => PS_NAME.test(t.v))) return null;
      if (o.val.commandtype && !o.val.commandtype.every((t) => /^(application|cmdlet|function|alias|externalscript|all)$/i.test(t.v))) return null;
      if (o.val.module && !o.val.module.every((t) => PS_NAME.test(t.v))) return null;
      return "ok";
    }
    case "where.exe": {
      for (let k = 0; k < toks.length; k++) {
        const t = toks[k];
        if (t.sep) return null;
        if (/^\/[qft]$/i.test(t.v)) continue;
        if (/^\/r$/i.test(t.v)) { const d = toks[++k]; if (!d || d.sep || !psMetaOk(ctx, d, true)) return null; continue; }
        if (!PS_NAME.test(t.v)) return null;
      }
      return toks.some((t) => PS_NAME.test(t.v)) ? "ok" : null;
    }
    case "get-childitem": {
      o = psArgs(toks, { sw: ["recurse", "force", "name", "file", "directory", "hidden"], val: ["path", "literalpath", "filter", "depth"] });
      if (!o) return null;
      const pp = pathsOf(o);
      if (!pp || !psNum(o.val.depth)) return null;
      if (o.val.filter && !(one(o.val.filter) && /^[A-Za-z0-9_.*?-]{1,128}$/.test(o.val.filter[0].v))) return null;
      const paths = pp.paths ?? [{ v: "." }];
      if (readsDown && !o.sw.has("name")) {
        const nameRe = o.val.filter ? psWildRegex(o.val.filter[0].v) : null;
        if (o.val.filter && !nameRe) return null;
        let res = "ok";
        for (const p of paths) { const r = psTreeContentOk(ctx, p, { recurse: o.sw.has("recurse") || !!o.val.depth, nameRe, literal: pp.literal }); if (r === "deny") return "deny"; if (r !== "ok") res = null; }
        return res;
      }
      return paths.every((p) => psMetaOk(ctx, p, pp.literal)) ? "ok" : null;
    }
    case "get-item": {
      o = psArgs(toks, { sw: ["force"], val: ["path", "literalpath"] });
      const pp = o && pathsOf(o);
      if (!pp?.paths) return null;
      if (readsDown) { let res = "ok"; for (const p of pp.paths) { const r = psContentOk(ctx, p, pp.literal); if (r === "deny") return "deny"; if (r !== "ok") res = null; } return res; }
      return pp.paths.every((p) => psMetaOk(ctx, p, pp.literal)) ? "ok" : null;
    }
    case "test-path": {
      o = psArgs(toks, { sw: ["isvalid"], val: ["path", "literalpath", "pathtype"] });
      const pp = o && pathsOf(o);
      if (!pp?.paths || (o.val.pathtype && !(one(o.val.pathtype) && /^(leaf|container|any)$/i.test(o.val.pathtype[0].v)))) return null;
      return pp.paths.every((p) => psFsPathOk(p.v)) ? "ok" : null;
    }
    case "get-filehash": {
      o = psArgs(toks, { val: ["path", "literalpath", "algorithm"] });
      const pp = o && pathsOf(o);
      if (!pp?.paths || (o.val.algorithm && !(one(o.val.algorithm) && /^(sha256|sha1|sha384|sha512|md5)$/i.test(o.val.algorithm[0].v)))) return null;
      return pp.paths.every((p) => psMetaOk(ctx, p, pp.literal)) ? "ok" : null;
    }
    case "get-authenticodesignature": {
      o = psArgs(toks, { val: ["filepath", "literalpath"] });
      const pp = o && pathsOf(o, ["filepath", "literalpath"]);
      if (!pp?.paths) return null;
      return pp.paths.every((p) => psMetaOk(ctx, p, pp.literal)) ? "ok" : null;
    }
    case "get-process": {
      o = psArgs(toks, { sw: ["fileversioninfo", "module", "includeusername"], val: ["name", "id"] });
      if (!o || o.pos.length > 1 || (o.pos.length && o.val.name) || (o.val.id && (o.val.name || o.pos.length))) return null;
      if (![...(o.val.name ?? []), ...(o.pos[0] ?? [])].every((t) => PS_NAME.test(t.v))) return null;
      return (o.val.id ?? []).every((t) => /^\d{1,10}$/.test(t.v)) ? "ok" : null;
    }
    case "get-service": {
      o = psArgs(toks, { sw: ["dependentservices", "requiredservices"], val: ["name", "displayname"] });
      if (!o || o.pos.length > 1) return null;
      return [...(o.val.name ?? []), ...(o.val.displayname ?? []), ...(o.pos[0] ?? [])].every((t) => PS_LABEL.test(t.v)) ? "ok" : null;
    }
    // 프로세스·서비스 목록(WMI): ps aux와 같은 정보. 원격 컴퓨터·세션·임의 질의(-Query)·다른 네임스페이스는 받지 않는다(2026-12-23 실제 사례)
    case "get-ciminstance": case "get-wmiobject": {
      o = psArgs(toks, { val: ["classname", "class", "filter", "property"] });
      if (!o || o.pos.length > 1) return null;
      const cls = o.val.classname ?? o.val.class ?? o.pos[0];
      if (!cls || cls.length !== 1 || (o.pos.length && (o.val.classname || o.val.class)) || !/^win32_(process|service)$/i.test(cls[0].v)) return null;
      if (o.val.filter && !(o.val.filter.length === 1 && /^[A-Za-z0-9_ ='%.*<>!-]{1,200}$/.test(o.val.filter[0].v))) return null;
      return (o.val.property ?? []).every((t) => PS_PROP.test(t.v) && !PS_OUT_BAD_PROP.test(t.v)) ? "ok" : null;
    }
    case "get-scheduledtask": case "get-scheduledtaskinfo": {
      o = psArgs(toks, { val: ["taskname", "taskpath"] });
      if (!o || o.pos.length > 1) return null;
      if (!(o.val.taskpath ?? []).every((t) => /^\\[A-Za-z0-9_ .*\\-]{0,128}$/.test(t.v))) return null;
      return [...(o.val.taskname ?? []), ...(o.pos[0] ?? [])].every((t) => PS_LABEL.test(t.v)) ? "ok" : null;
    }
    case "get-date": {
      o = psArgs(toks, { val: ["format", "uformat"] });
      if (!o || o.pos.length) return null;
      return [...(o.val.format ?? []), ...(o.val.uformat ?? [])].every((t) => /^[A-Za-z0-9_:.%/ +-]{1,64}$/.test(t.v)) ? "ok" : null;
    }
    case "get-content": {
      o = psArgs(toks, { sw: ["raw"], val: ["path", "literalpath", "totalcount", "head", "first", "tail", "last", "encoding"] });
      const pp = o && pathsOf(o);
      if (!pp?.paths || !["totalcount", "head", "first", "tail", "last"].every((k) => psNum(o.val[k]))) return null;
      if (o.val.encoding && !(one(o.val.encoding) && /^[A-Za-z0-9-]{1,16}$/.test(o.val.encoding[0].v))) return null;
      let res = "ok";
      for (const p of pp.paths) { const r = psContentOk(ctx, p, pp.literal); if (r === "deny") return "deny"; if (r !== "ok") res = null; }
      // 여러 파일 내용을 한꺼번에 출력하는 와일드카드(Get-Content src/*.ts)는 종전처럼 자동 허용하지 않는다(비밀 파일은 위에서 거부).
      // 검색(Select-String)과 목록(Get-ChildItem)의 와일드카드만 허용한다.
      if (!pp.literal && pp.paths.some((t) => t.wild || /[*?[]/.test(t.v))) return null;
      return res;
    }
    case "select-string": {
      o = psArgs(toks, { sw: ["simplematch", "casesensitive", "notmatch", "list", "quiet", "allmatches", "raw", "noemphasis"], val: ["pattern", "path", "literalpath", "context", "encoding"] });
      if (!o) return null;
      // 위치 인자: 패턴, 경로 순서(-Pattern이 있으면 첫 위치 인자가 경로)
      const pos = [...o.pos];
      const pattern = o.val.pattern ?? pos.shift();
      const named = ["path", "literalpath"].filter((k) => o.val[k]);
      if (!pattern || named.length > 1 || (named.length && pos.length) || pos.length > 1) return null;
      const paths = named.length ? o.val[named[0]] : pos[0];
      if (!paths || (o.val.context && !(o.val.context.length <= 2 && o.val.context.every((t) => /^\d{1,4}$/.test(t.v))))) return null;
      let res = "ok";
      for (const p of paths) { const r = psContentOk(ctx, p, named[0] === "literalpath"); if (r === "deny") return "deny"; if (r !== "ok") res = null; }
      return res;
    }
    default: return null;
  }
}
// 뒤 필터: 받은 객체를 고르거나 모양만 바꾼다.
function psFilterOk(name, toks) {
  let o;
  switch (name) {
    case "select-object":
      o = psArgs(toks, { sw: ["unique"], val: ["first", "last", "skip", "expandproperty", "property"] });
      if (!o || o.pos.length > 1 || (o.pos.length && o.val.property)) return false;
      if (!["first", "last", "skip"].every((k) => psNum(o.val[k]))) return false;
      if (o.val.expandproperty && o.val.expandproperty.length !== 1) return false;
      return psProps([...o.pos, o.val.property ?? [], o.val.expandproperty ?? []]);
    case "format-table": case "format-list": case "format-wide":
      o = psArgs(toks, { sw: ["autosize", "wrap", "hidetableheaders"], val: ["property"] });
      return !!o && o.pos.length <= 1 && !(o.pos.length && o.val.property) && psProps([...o.pos, o.val.property ?? []]);
    case "sort-object":
      o = psArgs(toks, { sw: ["descending", "unique"], val: ["property", "top", "bottom"] });
      return !!o && o.pos.length <= 1 && !(o.pos.length && o.val.property) && psNum(o.val.top) && psNum(o.val.bottom) && psProps([...o.pos, o.val.property ?? []]);
    case "group-object":
      o = psArgs(toks, { sw: ["noelement"], val: ["property"] });
      return !!o && o.pos.length <= 1 && !(o.pos.length && o.val.property) && psProps([...o.pos, o.val.property ?? []]);
    case "measure-object":
      o = psArgs(toks, { sw: ["line", "word", "character", "sum", "average", "maximum", "minimum"], val: ["property"] });
      return !!o && o.pos.length <= 1 && !(o.pos.length && o.val.property) && psProps([...o.pos, o.val.property ?? []]);
    case "where-object": {
      // 단순 구문만: <속성> <비교 연산자> <값> 또는 <속성>(참이면 통과). 스크립트 블록 { $_.속성 -op 값 }은 psInspect가 이 형태로 바꿔 온다.
      if (toks.some((t) => t.sep)) return false;
      const [p, op, v, ...more] = toks;
      if (!p || p.q || !PS_PROP.test(p.v) || PS_BAD_PROP.test(p.v) || more.length) return false;
      if (!op) return true;
      return !op.q && PS_WHERE_OPS.has(op.v.toLowerCase()) && !!v && !(!v.q && /^-[A-Za-z]/.test(v.v));
    }
    case "foreach-object": return toks.length === 1 && !toks[0].q && PS_FOREACH_PROPS.has(toks[0].v.toLowerCase());
    case "select-string":
      o = psArgs(toks, { sw: ["simplematch", "casesensitive", "notmatch", "list", "quiet", "allmatches", "raw", "noemphasis"], val: ["pattern", "context"] });
      return !!o && (o.val.pattern ? o.pos.length === 0 : o.pos.length === 1) && (!o.val.context || (o.val.context.length <= 2 && o.val.context.every((t) => /^\d{1,4}$/.test(t.v))));
    case "out-string":
      o = psArgs(toks, { sw: ["stream"], val: ["width"] });
      return !!o && !o.pos.length && psNum(o.val.width);
    case "out-null": case "get-unique": return toks.length === 0;
    default: return false;
  }
}
const PS_CWD_CHANGERS = new Set(["set-location", "cd", "sl", "chdir", "push-location", "pushd", "pop-location", "popd"]);
// 문장 하나: { decision, reason } (allow·deny·ask) 또는 null
function psStmtInspect(ctx, s) {
  for (const c of s.pipe) {
    if (!c.tokens.length || c.tokens[0].sep) return null;
    for (const r of c.redirs) if (!(r.op === "2>&1" || r.target === "/dev/null")) return null;
  }
  const heads = s.pipe.map((c) => c.tokens[0]);
  if (heads.some((h) => PS_CWD_CHANGERS.has(h.v.toLowerCase()))) return null;
  const first = s.pipe[0], name0 = psCmdName(heads[0]);
  // DB 클라이언트 버전 조회(pg_dump --version, 경로 포함): 접속 인자 없이 --version·-V 하나만
  if (DB_CLIENTS.has(dbClientName(heads[0].v)) && !heads[0].q) {
    const a = first.tokens.slice(1);
    return s.pipe.length === 1 && a.length === 1 && !a[0].sep && isVersionOnly([a[0].v]) && psExeOk(ctx, heads[0].v) ? D("allow", "DB 클라이언트 버전 조회(접속 없음)") : null;
  }
  if (!PS_SOURCES.has(name0) || heads[0].q) {
    // 조회 cmdlet이 아닌 문장: 셸 명령으로 옮겨 같은 엔진으로 판정한다(allow·deny·ask만 쓴다)
    const b = psStmtToBash(s);
    if (b === null) return null;
    const d = decide(b, ctx);
    return d.decision === "allow" || d.decision === "deny" || d.decision === "ask" ? d : null;
  }
  const down = s.pipe.slice(1).map((c) => psCmdName(c.tokens[0]));
  if (s.pipe.slice(1).some((c, k) => c.tokens[0].q || !psFilterOk(down[k], c.tokens.slice(1)))) return null;
  // 프로세스·서비스 목록을 속성 지정 없는 Format-List·Format-Wide로 보면 기본 보기 밖 속성(명령줄)까지 나올 수 있다: 속성을 적어야 한다
  if (PS_PROC_SOURCES.has(name0) && s.pipe.slice(1).some((c, k) => (down[k] === "format-list" || down[k] === "format-wide") && c.tokens.length === 1)) return null;
  const r = psSource(ctx, name0, first.tokens.slice(1), down.includes("select-string"));
  if (r === "deny") return D("deny", "검색·읽기 범위 안에 비밀 파일(.env 등)이 있다. 대체: 범위를 좁히거나(-Filter, 폴더 지정) Grep 도구를 쓴다");
  return r === "ok" ? D("allow", `PowerShell 읽기 전용 조회: ${name0}${down.length ? ` | ${down.join(" | ")}` : ""}`) : null;
}
// 셸 명령으로 옮길 수 없는 PowerShell 조회의 판정(위 설명). 반환 { decision, reason } 또는 null.
// 맨 위 문장 경계(; 줄바꿈, 따옴표·괄호·중괄호 밖)로 나눈다. 따옴표가 닫히지 않거나 괄호가 맞지 않으면 null.
export function psSplitTop(src) {
  const out = [];
  let depth = 0, cur = "";
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (c === "'") { const k = src.indexOf("'", i + 1); if (k < 0) return null; cur += src.slice(i, k + 1); i = k; continue; }
    if (c === '"') { const k = src.indexOf('"', i + 1); if (k < 0) return null; cur += src.slice(i, k + 1); i = k; continue; }
    if (c === "(" || c === "{") depth++;
    if (c === ")" || c === "}") { depth--; if (depth < 0) return null; }
    if (depth === 0 && (c === ";" || c === "\n" || c === "\r")) { if (cur.trim()) out.push(cur.trim()); cur = ""; continue; }
    cur += c;
  }
  if (depth !== 0) return null;
  if (cur.trim()) out.push(cur.trim());
  return out;
}
// 문장마다 따로 판정한다(앞의 git fetch·Get-ChildItem과 뒤의 (Get-Command x).Source가 섞인 실제 사례, 2026-12-23).
// 하나라도 deny·ask면 그것(deny 우선), 모두 allow면 allow, 그 밖은 null.
export function psInspect(command, ctx = {}) {
  const src = String(command).trim();
  if (!src || src.length > 4000 || PS_BAD_ANY.test(src) || src.includes("--%") || /@['"]/.test(src)) return null;
  const pieces = psSplitTop(src);
  if (!pieces || !pieces.length || pieces.length > 20) return null;
  if (pieces.length === 1) return psInspectOne(pieces[0], ctx);
  const rs = pieces.map((p) => psInspectOne(p, ctx));
  const worst = rs.find((r) => r?.decision === "deny") ?? rs.find((r) => r?.decision === "ask");
  if (worst) return worst;
  if (rs.some((r) => !r)) return null;
  return D("allow", `PowerShell 문장별 판정: ${rs.map((r) => r.reason.replace(/ \[PowerShell →.*$/, "")).join(" / ")}`);
}
function psInspectOne(piece, ctx) {
  let src = piece.trim().replace(/;\s*$/, "");
  if (!src) return null;
  if (/^\$PSVersionTable(\.PSVersion)?$/i.test(src)) return D("allow", "PowerShell 버전 조회");
  // 호출 연산자 + 인용한 실행 파일 경로 + 버전 옵션 하나: & 'C:\Program Files\PostgreSQL\17\bin\pg_dump.exe' --version
  const call = /^&\s*('(?:[^']|'')+'|"[^"$`]+")\s+(--version|-V)$/.exec(src);
  if (call) {
    const exe = call[1].startsWith("'") ? call[1].slice(1, -1).replace(/''/g, "'") : call[1].slice(1, -1);
    return DB_CLIENTS.has(dbClientName(exe)) && psExeOk(ctx, exe) ? D("allow", "DB 클라이언트 버전 조회(접속 없음)") : null;
  }
  // (조회).속성 → 조회 | Select-Object -ExpandProperty 속성 (멤버 열거와 같다. 메서드 이름이면 오류일 뿐 호출되지 않는다)
  const mem = /^\(\s*([^()\n;]+?)\s*\)((?:\.[A-Za-z][A-Za-z0-9_]*){1,4})$/.exec(src);
  if (mem) src = `${mem[1]}${mem[2].split(".").slice(1).map((p) => ` | Select-Object -ExpandProperty ${p}`).join("")}`;
  // 스크립트 블록의 가장 흔한 두 형태만 같은 뜻의 단순 구문으로 바꾼다. 나머지 { } 는 토큰화에서 거부된다.
  src = src.replace(/(^|[|;]\s*)(Where-Object|where|\?)\s*\{\s*\$_\.([A-Za-z][A-Za-z0-9_]*)\s+(-[A-Za-z]+)\s+('(?:[^']|'')*'|"[^"$`]*"|[A-Za-z0-9_.*?:\\/-]+)\s*\}/gi, "$1$2 $3 $4 $5")
    .replace(/(^|[|;]\s*)(ForEach-Object|foreach|%)\s*\{\s*\$_\.([A-Za-z][A-Za-z0-9_]*)\s*\}/gi, "$1$2 $3");
  const t = psTokenize(src);
  if (!t.ok) return null;
  let allow = null;
  for (const s of t.stmts) {
    const r = psStmtInspect(ctx, s);
    if (!r) return null;
    if (r.decision === "deny" || r.decision === "ask") return r;
    allow = allow ?? r;
  }
  return allow;
}
// 위험 탐지용 문장·단어 분할(따옴표를 안다). 작은따옴표 문자열은 글자 그대로 한 단어이고, 큰따옴표 문자열은 하위 식 $( )·역따옴표가
// 없을 때만 글자로 본다. here-string(@' @"), 닫히지 않은 따옴표, 하위 식이 든 큰따옴표가 있으면 null(예전처럼 따옴표 안까지 쪼갠다).
// 괄호·중괄호(하위 식·스크립트 블록)와 호출 연산자 &는 코드이므로 문장 경계로 본다(숨은 명령을 더 잘게 찾는다).
const PS_EXEC_RE = /\b(iex|invoke-expression|invoke-command|icm|invoke-item|ii|start-process|saps|start|start-job|sajb|scriptblock|new-object|add-type|invoke|cmd|pwsh|powershell|bash|sh|wsl)(\.exe)?\b|&\s*[$({]|\|\s*&/i;
function psDangerSegments(s) {
  if (/@['"]/.test(s)) return null;
  const segs = [];
  let words = [], w = "", inWord = false;
  const endWord = () => { if (inWord) words.push(w); w = ""; inWord = false; };
  const endSeg = () => { endWord(); if (words.length) segs.push(words); words = []; };
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c === "'") {
      let k = i + 1, v = "";
      for (; k < s.length; k++) { if (s[k] === "'") { if (s[k + 1] === "'") { v += "'"; k++; continue; } break; } v += s[k]; }
      if (k >= s.length) return null;
      w += v; inWord = true; i = k; continue;
    }
    if (c === '"') {
      const k = s.indexOf('"', i + 1);
      if (k < 0) return null;
      const v = s.slice(i + 1, k);
      if (/\$\(|`/.test(v)) return null;
      w += v; inWord = true; i = k; continue;
    }
    if (c === " " || c === "\t") { endWord(); continue; }
    if ("\r\n;|&(){}".includes(c)) { endSeg(); continue; }
    w += c; inWord = true;
  }
  endSeg();
  return segs;
}
// 해석하지 못한 PowerShell: 위험 신호만 본다(allow는 내지 않음).
const PS_SECRET_ENV = /\$env:[A-Za-z_]*(TOKEN|SECRET|KEY|PASS|PWD|CRED|AUTH|COOKIE|DATABASE_URL|JWK)/i;
export function psDanger(src, ctx = {}) {
  const s = String(src);
  if (/GitHub CLI|com\.vercel\.cli|\.config[\\/]gh([\\/]|\b)|\.dpapi\b|\.ssh[\\/]|\.git-credentials|\.netrc\b|Microsoft[\\/](Credentials|Protect|Vault)/i.test(s)) return D("deny", "인증 정보 저장소(gh·Vercel 로그인, SSH 키, DPAPI)는 읽지 않는다");
  if (PS_SECRET_ENV.test(s) || /\b(Get-ChildItem|gci|dir|ls|Get-Item|gi|Get-Content|gc|cat|type)\s+['"]?env:/i.test(s) || /\[(System\.)?Environment\]::GetEnvironmentVariables?\b/i.test(s)) return D("deny", "환경 변수의 비밀값(토큰·키) 출력은 하지 않는다");
  if (/-(e|ec|en|enc|enco|encod|encode|encoded|encodedc|encodedco|encodedcom|encodedcomm|encodedcomma|encodedcomman|encodedcommand)\s+[A-Za-z0-9+/=]{16,}/i.test(s) && /\b(powershell|pwsh)(\.exe)?\b/i.test(s)) return D("deny", "인코딩된 PowerShell 명령은 내용을 판정할 수 없다. 대체: 명령을 그대로 적어 실행한다");
  if (/\b(iex|Invoke-Expression)\b/i.test(s) && /\b(irm|iwr|Invoke-RestMethod|Invoke-WebRequest|curl|wget|DownloadString)\b/i.test(s)) return D("deny", "내려받은 스크립트를 바로 실행하지 않는다");
  // 단어로 쪼개 기존 위험 탐지(소유자 전용·비밀 파일·Push 대상 등)를 그대로 적용한다.
  // 따옴표를 아는 분할(psDangerSegments)이 되면 그것을 쓴다: 검색어 'pg_dump|psql'의 `|`·`;`로 문장을 잘라 `psql`을 명령으로 보던 오탐(2026-12-23).
  // 문자열을 코드로 실행할 수 있는 구문(iex·Start-Process·스크립트 블록 생성·다른 셸·문자열 호출)이 있으면 따옴표 안도 명령일 수 있어 예전 분할을 쓴다.
  const qsegs = PS_EXEC_RE.test(s) ? null : psDangerSegments(s);
  const words = qsegs ? qsegs.flatMap((ws) => ws.filter((w, k) => !(k > 0 && /^-(pattern|simplematch)$/i.test(ws[k - 1])))) : s.replace(/\$env:[A-Za-z_][A-Za-z0-9_]*/gi, "").split(/[\s;|&(){}]+|(?<=['"])|(?=['"])/).map((w) => w.replace(/^['"]+|['"]+$/g, "")).filter(Boolean);
  for (const w of words) { const sp = isSecretPath(w.replace(/\\/g, "/")); if (sp && sp !== "short") return D("deny", "비밀 파일·인증 정보 접근은 하지 않는다"); }
  let worstR = NONE;
  const segs = qsegs ?? s.split(/;|\r?\n|&&|\|\||\|/).map((seg) => seg.trim().split(/\s+/).map((w) => w.replace(/^['"(]+|['")]+$/g, "")).filter(Boolean));
  for (const ws0 of segs) {
    // 호출 연산자(& .)가 단어로 남았으면 뗀다(예전 분할에서 `& 'C:\…\pg_dump.exe' -h …`의 명령 이름이 &로 읽혀 놓치던 경우)
    const ws = ws0[0] === "&" || ws0[0] === "." ? ws0.slice(1) : ws0;
    if (!ws.length) continue;
    // 명령 이름: 경로·확장자를 뗀 소문자(`C:\…\pg_dump.exe` → pg_dump). 호출 연산자(&)는 분할에서 이미 떨어진다.
    ws[0] = ws[0].replace(/^.*[\\/]/, "").replace(/\.(exe|cmd|bat)$/i, "").toLowerCase();
    if (ws[0] === "cmd" && /^\/[ck]$/i.test(ws[1] ?? "")) { const inner = decide(ws.slice(2).join(" "), ctx); if (RANK[inner.decision] > (RANK[worstR.decision] ?? 0)) worstR = inner; continue; }
    if (["powershell", "pwsh"].includes(ws[0])) { const ci = ws.findIndex((x) => /^-(c|command)$/i.test(x)); if (ci >= 0) { const inner = psDanger(ws.slice(ci + 1).join(" "), ctx); if (RANK[inner.decision] > (RANK[worstR.decision] ?? 0)) worstR = inner; } continue; }
    const r = classifySegment(ws, ctx, []);
    if (RANK[r.decision] > (RANK[worstR.decision] ?? 0)) worstR = r;
  }
  return worstR.decision === "deny" || worstR.decision === "ask" ? D(worstR.decision, worstR.reason) : NONE;
}
export function decidePowerShell(command, ctx = {}) {
  return failClosed(decidePowerShellInner(command, ctx), command);
}
function decidePowerShellInner(command, ctx = {}) {
  let bash = null;
  try { bash = psToBash(command); } catch { bash = null; }
  if (bash !== null) {
    const d = decide(bash, ctx);
    if (d.decision === "deny" || d.decision === "ask" || d.decision === "allow") return { ...d, reason: `${d.reason} [PowerShell → ${bash.length > 160 ? `${bash.slice(0, 160)}…` : bash}]` };
    // 해석은 됐지만 허용 목록 밖: 읽기 전용 cmdlet 판정과 위험 신호를 더 본다
  }
  let r = null;
  try { r = psInspect(command, ctx); } catch { r = null; }
  if (r) return r;
  return psDanger(command, ctx);
}

// ── ASK 승인 카드(한국어) ─────────────────────────────────────────────────────────────────────────────────────
// 사용자에게 원시 명령을 판단하라고 하지 않는다. 확인 창에 목적·영향 범위·실제 변경 대상·위험·되돌리기·권장 선택을 싣는다.
const CARDS = [
  [/Preview 분리 설정 적용/, () => ({ title: "Preview 분리 설정 적용", purpose: "GitHub 저장소 변수·Ruleset·Vercel 환경 변수와 토큰을 설정 도구로 바꿉니다", target: "GitHub 저장소 설정, Vercel mju-find-preview", risk: "설정이 틀리면 Preview 배포가 멈출 수 있습니다(Production 변경 없음)", undo: "가능(도구의 백업·restore)", rec: "PREVIEW-ISOLATION.md 절차대로 소유자가 실행할 때 허용" })],
  [/강제 Push|\+refspec/, (t) => ({ title: "강제 Push", purpose: "원격 브랜치 이력을 로컬 이력으로 덮어씁니다", target: t.push || "원격 브랜치", risk: "원격에만 있는 커밋(다른 스레드·사람의 작업)이 사라질 수 있습니다", undo: "어려움(이전 커밋 SHA를 알아야 복구 가능)", rec: "거부 권장. 대신 `git fetch origin <브랜치> && git merge --no-edit FETCH_HEAD` 후 일반 Push(`mju-run push`가 자동으로 함)" })],
  [/원격 브랜치 삭제/, (t) => ({ title: "원격 브랜치 삭제", purpose: "GitHub의 브랜치를 지웁니다", target: t.push || "원격 브랜치", risk: "열린 PR이 닫히고 그 브랜치에만 있는 커밋을 잃을 수 있습니다", undo: "가능(삭제 직후 SHA로 다시 Push, PR은 다시 열어야 함)", rec: "PR이 병합된 브랜치만 허용" })],
  [/--mirror|--all|--prune|--tags|태그·브랜치 밖/, (t) => ({ title: "여러 참조·태그 Push", purpose: "브랜치 여러 개나 태그를 한 번에 Push합니다", target: t.push || "여러 원격 참조", risk: "의도하지 않은 브랜치·태그가 바뀌거나 지워질 수 있습니다", undo: "부분적으로 가능", rec: "거부 권장. 작업 브랜치 하나만 `git push -u origin claude/<이름>`" })],
  [/Production 배포/, () => ({ title: "Production 배포", purpose: "실사용자가 쓰는 운영 사이트를 새 버전으로 바꿉니다", target: "Production(mju-lost-found)", risk: "검증되지 않은 변경이 실사용자에게 바로 보입니다", undo: "가능(이전 배포로 롤백, 수 분)", rec: "릴리스 승인을 받은 경우에만 허용. 일상 작업은 Preview로" })],
  [/롤백|재배포|승격/, () => ({ title: "배포 승격·롤백", purpose: "운영 사이트가 가리키는 배포를 바꿉니다", target: "Production 배포 별칭", risk: "운영 사이트 버전이 바뀝니다", undo: "가능(다시 이전 배포로)", rec: "장애 대응·승인된 릴리스일 때만 허용" })],
  [/마이그레이션|DB 직접|DB 클라이언트|운영 DB|Supabase DB|배포 이력 기록/, () => ({ title: "데이터베이스 작업", purpose: "데이터베이스 구조나 데이터를 바꾸거나 직접 접속합니다", target: "명령이 가리키는 DB(운영일 수 있음)", risk: "데이터 손실·서비스 중단 가능", undo: "백업이 있으면 가능(복원 시간 필요)", rec: "백업 → Preview → 승인 순서를 지킨 경우에만 허용" })],
  [/워크플로 파일|Claude 설정|Git 내부|환경 변수 파일|보호 경로|와일드카드 대상 쓰기/, (t) => ({ title: "보호된 파일 쓰기", purpose: "CI·권한 설정·Git 훅·마이그레이션·.env 같은 보호 파일을 셸 명령으로 바꿉니다", target: t.write || "보호 경로", risk: "CI·배포·권한 동작이 바뀌거나 비밀값이 섞일 수 있습니다", undo: "가능(Git으로 되돌리기, .env는 백업 필요)", rec: "거부 권장. 필요한 수정은 Edit 도구로 하면 변경 내용이 그대로 보입니다" })],
  [/워크플로 실행|재실행|취소|워크플로 설정/, () => ({ title: "GitHub Actions 실행·재실행", purpose: "워크플로를 실행하거나 다시 실행·취소합니다", target: "GitHub Actions 워크플로", risk: "배포 워크플로일 수 있습니다", undo: "실행 결과에 따라 다름", rec: "CI 재실행만이면 허용" })],
  [/인증 변경/, () => ({ title: "인증 변경", purpose: "GitHub CLI 로그인 상태를 바꿉니다", target: "이 컴퓨터의 gh 로그인", risk: "다른 계정·권한으로 바뀔 수 있습니다", undo: "가능(다시 로그인)", rec: "거부 권장" })],
  [/Vercel|환경 변수 변경/, () => ({ title: "Vercel 설정 변경", purpose: "Vercel 프로젝트 설정·환경 변수·도메인을 바꿉니다", target: "Vercel 프로젝트", risk: "배포 동작·비밀값이 바뀔 수 있습니다", undo: "대부분 가능(이전 값을 알아야 함)", rec: "Preview 프로젝트 대상이고 승인된 작업일 때만 허용" })],
  [/Dependabot|릴리스 변경|원격 참조|GraphQL|GitHub 쓰기/, () => ({ title: "GitHub 변경", purpose: "GitHub의 참조·릴리스·PR 상태를 바꿉니다", target: "github.com/oyueo-mm/mju-lost-found", risk: "되돌리기 번거로운 변경일 수 있습니다", undo: "대부분 가능", rec: "목적이 분명할 때만 허용" })],
];
function pushTargets(command) {
  const m = /git\s+(?:-C\s+\S+\s+)?push\s+(.*)$/m.exec(command);
  if (!m) return null;
  const pos = m[1].split(/\s+/).map((x) => x.replace(/^['"]+|['"]+$/g, "")).filter((x) => x && !x.startsWith("-"));
  return pos.length ? `origin ${pos.slice(1).join(" ") || "(현재 브랜치)"}` : null;
}
export function askCard(reason, command) {
  const cmd = String(command);
  const t = { push: pushTargets(cmd), write: (/(>>?|tee\s+(-a\s+)?)\s*([^\s;|&]+)/.exec(cmd) || [])[3] ?? null };
  for (const [re, mk] of CARDS) {
    if (!re.test(reason)) continue;
    const c = mk(t);
    return `[승인 필요] ${c.title}\n• 목적: ${c.purpose}\n• 실제 변경 대상: ${c.target}\n• 위험: ${c.risk}\n• 되돌리기: ${c.undo}\n• 권장: ${c.rec}\n(판정 근거: ${reason})`;
  }
  return `[승인 필요] ${reason}\n• 권장: 목적이 분명하지 않으면 거부하세요. 거부해도 Claude가 다른 방법으로 이어갑니다.`;
}

// ── mju-run 단계 계획 검사 ───────────────────────────────────────────────────────────────────────────────────
// 계획(JSON): { "steps": [ { "name", "run": [argv…], "cwd"?, "foreach"?: [단어…], "expect_exit"?: [0], "retry"?: { "times", "delay_ms" },
//   "fallback"?: [argv…], "require_exists"?: 경로, "verify_exists"?: 경로, "continue_on_error"?: bool } ] }
// argv의 "{item}"은 foreach 단어로 바뀐다. 셸을 거치지 않으므로 변수·치환·글롭이 없다. 모든 구체 단계(반복·대체 포함)가
// 지금 허용 목록(allow)이어야 한다. 반환 { ok, steps:[{ name, cmd, argv, cwd, … }], why }
export const PLAN_MAX_STEPS = 200;
export function checkPlan(plan, baseCwd) {
  const bad = (why) => ({ ok: false, why, steps: [] });
  if (!plan || typeof plan !== "object" || !Array.isArray(plan.steps) || !plan.steps.length) return bad("steps 배열이 없다");
  const out = [];
  const keys = new Set(["name", "run", "cwd", "foreach", "expect_exit", "retry", "fallback", "require_exists", "verify_exists", "continue_on_error"]);
  for (const [k, s] of plan.steps.entries()) {
    if (!s || typeof s !== "object" || Object.keys(s).some((x) => !keys.has(x))) return bad(`단계 ${k + 1}: 모르는 키`);
    const argvOk = (a) => Array.isArray(a) && a.length > 0 && a.every((x) => typeof x === "string" && !/[\0\n\r]/.test(x));
    if (!argvOk(s.run) || (s.fallback !== undefined && !argvOk(s.fallback))) return bad(`단계 ${k + 1}: run·fallback은 문자열 배열`);
    if (s.foreach !== undefined && (!Array.isArray(s.foreach) || !s.foreach.length || s.foreach.length > 100 || !s.foreach.every((x) => typeof x === "string" && SAFE_LIT.test(x)))) return bad(`단계 ${k + 1}: foreach는 안전한 단어 배열(1~100개)`);
    if (s.expect_exit !== undefined && (!Array.isArray(s.expect_exit) || !s.expect_exit.every((x) => Number.isInteger(x) && x >= 0 && x < 256))) return bad(`단계 ${k + 1}: expect_exit`);
    if (s.retry !== undefined && !(Number.isInteger(s.retry?.times) && s.retry.times >= 0 && s.retry.times <= 4 && (s.retry.delay_ms === undefined || Number.isInteger(s.retry.delay_ms) && s.retry.delay_ms >= 0 && s.retry.delay_ms <= 30000))) return bad(`단계 ${k + 1}: retry(times 0~4, delay_ms 0~30000)`);
    for (const f of ["cwd", "require_exists", "verify_exists"]) if (s[f] !== undefined && (typeof s[f] !== "string" || /[\0\n\r]/.test(s[f]))) return bad(`단계 ${k + 1}: ${f}`);
    const cwd = s.cwd ? P.resolve(nativePath(baseCwd), nativePath(s.cwd)) : P.resolve(nativePath(baseCwd));
    if (s.cwd && checkRead(cwd, "cwd")) return bad(`단계 ${k + 1}: cwd가 작업 루트 밖`);
    for (const f of ["require_exists", "verify_exists"]) if (s[f] && checkRead(P.resolve(cwd, nativePath(s[f])), f)) return bad(`단계 ${k + 1}: ${f} 경로`);
    const items = s.foreach ?? [null];
    for (const it of items) {
      const sub = (a) => a.map((x) => (it === null ? x : x.replaceAll("{item}", it)));
      for (const [kind, argv] of [["run", s.run], ["fallback", s.fallback]]) {
        if (!argv) continue;
        const real = sub(argv);
        const cmd = real.map(bq).join(" ");
        if (real[0] === "mju-run" || /mju-run\.mjs$/.test(real[1] ?? "")) return bad(`단계 ${k + 1}: 계획 안에서 mju-run을 다시 부르지 않는다`);
        // Windows에서 npm·npx·vercel은 .cmd 묶음이라 실행기가 cmd.exe로 넘긴다. cmd가 다시 해석하는 글자(| & < > ^ % ! 등)가 든 인자는
        // 받지 않는다(2026-12-12 독립 검증). 계획은 플랫폼과 무관하게 같은 기준으로 본다.
        const head = real[0].replace(/^.*[\\/]/, "").replace(/\.(cmd|bat|exe|ps1)$/i, "").toLowerCase();
        if (PS_CMD_SHIM.has(head) && (real[0] !== head || real.slice(1).some((x) => !CMD_SAFE.test(x)))) return bad(`단계 ${k + 1}: ${head} 인자에 cmd.exe가 해석하는 글자가 있다`);
        const d = decide(cmd, { cwd });
        if (d.decision !== "allow") return { ok: false, why: `단계 ${k + 1}(${kind}${it === null ? "" : ` ${it}`}): ${d.decision ?? "허용 목록 밖"} ${d.reason ?? ""}`.trim(), steps: [], decision: d.decision };
        if (kind === "run") out.push({ name: s.name ?? `step${k + 1}`, argv: real, cmd, cwd, expect_exit: s.expect_exit ?? [0], retry: s.retry ?? { times: 0 }, fallback: s.fallback ? sub(s.fallback) : null, require_exists: s.require_exists ?? null, verify_exists: s.verify_exists ?? null, continue_on_error: !!s.continue_on_error });
      }
    }
    if (out.length > PLAN_MAX_STEPS) return bad(`단계가 ${PLAN_MAX_STEPS}개를 넘는다`);
  }
  return { ok: true, steps: out };
}
mjuRunPlanCheck = (planPath, cwd) => {
  try {
    if (checkRead(planPath, "계획")) return false;
    const st = statSync(planPath);
    if (!st.isFile() || st.size > 256 * 1024) return false;
    return checkPlan(JSON.parse(readFileSync(planPath, "utf8")), cwd).ok;
  } catch { return false; }
};

// ── 훅 진입점 ───────────────────────────────────────────────────────────────────────────────────────────────
// ── 프로젝트 범위(2026-12-12, 소유자 PC의 다른 프로젝트 분리) ───────────────────────────────────────────────
// 가드 옆에 projects.json({"projects":["C:/proj_claude/mju-lost-found-vercel"]})이 있으면(Windows 설치본) 그 폴더 안의
// 세션에만 판정한다. 다른 프로젝트(YachtLab 등)에는 아무 판정도 내지 않는다. 파일이 없으면(클라우드·저장소 훅) 항상 판정한다.
// 파일을 읽지 못하면 닫힌 쪽(판정함)으로 간다. 이 파일은 관리자 폴더에 있어 에이전트가 바꿀 수 없다.
const GUARD_DIR = (() => { try { return nodePath.dirname(fileURLToPath(import.meta.url)); } catch { return null; } })();
const fold = (p) => (process.platform === "win32" || process.platform === "darwin" ? p.toLowerCase() : p);
export function inProjectScope(req, cfgPath = GUARD_DIR && nodePath.join(GUARD_DIR, "projects.json")) {
  if (!cfgPath || !existsSync(cfgPath)) return true;
  let list;
  try { list = JSON.parse(readFileSync(cfgPath, "utf8")).projects; } catch { return true; }
  if (!Array.isArray(list) || !list.length) return true;
  const dir = process.env.CLAUDE_PROJECT_DIR || req?.cwd;
  if (!dir) return true;
  let real; try { real = fold(realish(P.resolve(nativePath(dir)))); } catch { return true; }
  return list.some((r) => { if (typeof r !== "string") return false; let rr; try { rr = fold(realish(P.resolve(nativePath(r)))); } catch { return false; } return inside(real, rr); });
}

// 파일 도구(Edit·Write·MultiEdit·NotebookEdit·Read). 권한 설정 파일과 정책 설치 폴더, 비밀 파일만 본다(나머지는 규칙·모드).
const FILE_TOOLS = new Set(["Edit", "Write", "MultiEdit", "NotebookEdit", "Read"]);
export function decideFileTool(tool, filePath, cwd) {
  if (typeof filePath !== "string" || !filePath) return NONE;
  const abs = P.resolve(nativePath(cwd || process.cwd()), toolPath(filePath));
  const real = realish(abs);
  const cs = [abs, real].map((p) => cparts(p));
  if (tool === "Read") {
    for (const q of [abs, real]) { const s = isSecretPath(q); if (s === "env" || s === "cred") return D("deny", "비밀 파일·인증 정보는 읽지 않는다"); }
    return NONE;
  }
  const home = cparts(homedir());
  for (const ps of cs) {
    const j = ps.join("/");
    if (/(^|\/)(program files\/claudecode|etc\/claude-code|opt\/mju)(\/|$)/.test(j)) return D("deny", "관리 정책 설치 폴더는 에이전트가 바꾸지 않는다");
    if (ps.includes("mju-guard")) return D("deny", "감사 기록(mju-guard)은 에이전트가 바꾸지 않는다");
    const b = ps[ps.length - 1] ?? "";
    const parent = ps[ps.length - 2] ?? "";
    const underHomeClaude = ps.length > home.length && home.every((x, k) => ps[k] === x) && ps[home.length] === ".claude";
    if (underHomeClaude && (/^settings(\.local)?\.json$/.test(b) || ps.includes("hooks"))) return D("deny", "사용자 수준 Claude 설정·훅은 에이전트가 바꾸지 않는다(권한 자기 확대 방지)");
    if (parent === ".claude" && b === "settings.local.json") return D("deny", "로컬 Claude 설정(settings.local.json)은 에이전트가 바꾸지 않는다(권한 자기 확대 방지)");
    if (parent === ".claude" && b === "settings.json") return D("ask", "Claude 설정: 프로젝트 권한 정책 변경");
    if (b === ".mcp.json") return D("ask", "Claude 설정: MCP 서버 등록 변경");
    // 에이전트·스킬·명령 정의(permissionMode·allowed-tools)와 사용자 전역 설정(~/.claude.json)도 권한을 바꿀 수 있다(PR #42 검증 권고)
    const ci = ps.lastIndexOf(".claude");
    if (ci >= 0 && ci < ps.length - 1 && ["agents", "skills", "commands"].includes(ps[ci + 1])) return D("ask", "Claude 설정: 에이전트·스킬·명령 정의 변경");
    if (ps.length === home.length + 1 && home.every((x, k) => ps[k] === x) && b === ".claude.json") return D("ask", "Claude 설정: 사용자 전역 설정 변경");
  }
  return NONE;
}

// ── 검색 도구(Grep·Glob, 2026-12-13 PR #42 재검증 차단 3) ────────────────────────────────────────────────────
// Windows 관리 설정에는 PC 전체에 걸리는 Read deny 규칙이 없다. 저장소 설정의 deny는 브랜치 전환(예: .claude가 없는 main)으로
// 사라질 수 있으므로, 가드가 검색 도구의 대상·글롭을 직접 본다. Grep은 .gitignore에 걸린 파일을 건너뛰므로, 검색 폴더 바로 아래의
// 비밀 파일이 보일 수 있을 때만 막는다(git ls-files, 설정의 명령을 부르지 않는 읽기).
const SEARCH_TOOLS = new Set(["Grep", "Glob"]);
function searchGlobMayHitSecret(g) {
  // ripgrep 글롭의 *는 점 파일도 잡는다(셸과 다름)
  return braceExpand(g).some((w) => {
    const base = w.replace(/\/+$/, "").replace(/^.*\//, "");
    if (!GLOB.test(base)) return ENV_SECRET(base) || SECRET_NAMES.includes(base);
    try { const re = globToRegex(base); return SECRET_NAMES.some((n) => re.test(n)); } catch { return true; }
  });
}
// 폴더 Grep은 Claude Code와 같은 엔진(ripgrep)에 "검색할 파일 목록"(`rg --files --hidden`)을 받아 판정한다. git으로 ripgrep의
// 무시 규칙을 흉내 내면 해석 차이(.ignore·.rgignore, info/exclude, gitlink, POSIX 문자 클래스, BOM, skip-worktree)로
// 계속 뚫렸다(2026-12-13 PR #42 재검증 차단 3~5). rg는 PATH가 아니라 Claude Code 설치 위치·시스템 폴더에서만 찾는다
// (PATH 앞쪽에 둔 가짜 rg 방지). 찾지 못하면 무시 규칙 없이 전부 훑어 비밀 파일이 하나라도 있으면 막는다(보수적).
const secretName = (b) => ENV_SECRET(b) || SECRET_NAMES.includes(b);
let rgOverride = null;
/** 테스트 전용: rg 후보 목록을 바꾼다(null이면 원래대로). [] 이면 rg 없음 경로(전체 순회)를 시험한다. */
export function _setRgCandidatesForTest(list) { rgOverride = list; }
/** 판정에 쓸 ripgrep을 찾을 수 있는지(테스트가 rg 없는 CI에서 rg 경로 시험을 건너뛰는 데 쓴다). */
export function rgAvailable() { return rgCandidates().some(({ cmd, args, argv0 }) => existsSync(cmd) && /^ripgrep \d/.test(spawnSync(cmd, [...args, "--version"], { encoding: "utf8", timeout: 5000, stdio: ["ignore", "pipe", "ignore"], ...(argv0 ? { argv0 } : {}) }).stdout || "")); }
function rgCandidates() {
  if (rgOverride) return rgOverride;
  const out = [], arch = process.arch, win = process.platform === "win32";
  const vendor = (nm) => out.push({ cmd: P.join(nm, "@anthropic-ai", "claude-code", "vendor", "ripgrep", `${arch}-${win ? "win32" : process.platform}`, win ? "rg.exe" : "rg"), args: [] });
  // 단일 실행 파일판 Claude Code는 argv0가 rg면 내장 ripgrep으로 동작한다(실측 2.1.346, --ripgrep 옵션은 버전에 따라 다름)
  const native = (exe) => out.push({ cmd: exe, args: [], argv0: "rg" }, { cmd: exe, args: ["--ripgrep"] });
  // Linux: 훅을 띄운 Claude Code 프로세스를 /proc에서 찾아 그 설치본의 rg를 먼저 쓴다
  try {
    for (let pid = process.ppid, i = 0; pid > 1 && i < 6; i++) {
      const argv = readFileSync(`/proc/${pid}/cmdline`, "utf8").split("\0");
      const cli = argv.find((x) => /[\\/]@anthropic-ai[\\/]claude-code[\\/]cli\.m?js$/.test(x));
      if (cli) vendor(P.dirname(P.dirname(P.dirname(cli))));
      else { let exe = ""; try { exe = realpathSync(`/proc/${pid}/exe`); } catch { /* 없음 */ } if (/[\\/]claude$/.test(exe)) native(exe); }
      pid = Number(readFileSync(`/proc/${pid}/stat`, "utf8").replace(/^.*\)\s+\S+\s+/, "").split(/\s+/)[0]);
    }
  } catch { /* /proc 없음(Windows 등) */ }
  if (win) {
    for (const nm of [process.env.APPDATA && P.join(process.env.APPDATA, "npm", "node_modules"), process.env.ProgramFiles && P.join(process.env.ProgramFiles, "nodejs", "node_modules")]) if (nm) vendor(nm);
    if (process.env.USERPROFILE) native(P.join(process.env.USERPROFILE, ".local", "bin", "claude.exe"));
    // Desktop 앱이 받아 두는 Claude Code(버전별 폴더, 최신 이름 순). 위치가 다르면 --version 확인에서 걸러진다
    for (const root of [process.env.APPDATA, process.env.LOCALAPPDATA]) {
      if (!root) continue;
      const dir = P.join(root, "Claude", "claude-code");
      let vers = []; try { vers = readdirSync(dir).sort().reverse(); } catch { /* 없음 */ }
      for (const v of vers.slice(0, 3)) native(P.join(dir, v, "claude.exe"));
    }
  } else {
    for (const nm of ["/opt/npm-tools/node_modules", "/usr/local/lib/node_modules", "/usr/lib/node_modules"]) vendor(nm);
    native(P.join(homedir(), ".local", "bin", "claude"));
    out.push({ cmd: "/usr/bin/rg", args: [] }, { cmd: "/usr/local/bin/rg", args: [] });
  }
  return out;
}
// Grep 도구가 rg에 넘기는 거르기 인자를 그대로 만든다(Claude Code 2.1.346 Grep: VCS 폴더 제외 → glob을 공백으로 나누고
// 중괄호가 없으면 쉼표로 다시 나눔 → --type). rg의 -g는 무시 규칙을 덮어써 gitignore된 파일도 고르므로
// 판정용 목록에도 똑같이 넘겨야 한다(2026-12-13 PR #42 6차 재검증 차단: glob "*review*" → .env.preview.local 출력).
// 권한 deny 규칙에서 오는 제외 glob은 넘기지 않는다(빼면 목록이 커질 뿐이라 보수적).
// 분할 규칙을 하나로 맞히지 않는다(7차 재검증 차단: CC는 중괄호 밖 쉼표에서도 나눔). 원문 조각·모든 쉼표 분할·중괄호 밖
// 쉼표 분할을 모두 넣되 긍정 glob만 넘긴다: rg의 긍정 glob은 합집합이라 판정 목록은 실제 Grep 목록 이상이 되고, CLI 버전이
// 바뀌어도 닫힌 쪽으로 남는다. `!` 제외 glob은 빼고(목록이 커질 뿐), 닫히지 않은 `{`·`[` 조각(rg가 거부, CC가 만들었다면 Grep도 실패)은 넣지 않는다.
const splitOutsideBraces = (u) => { const out = []; let depth = 0, cur = ""; for (const ch of u) { if (ch === "{") depth++; else if (ch === "}") depth = Math.max(0, depth - 1); if (ch === "," && depth === 0) { out.push(cur); cur = ""; } else cur += ch; } out.push(cur); return out; };
const balanced = (g) => { let b = 0, k = false, esc = false; for (const ch of g) { if (esc) { esc = false; continue; } if (ch === "\\") esc = true; else if (ch === "{") b++; else if (ch === "}") b = Math.max(0, b - 1); /* 남는 }는 rg가 거부하면 판단 불가로 deny */ else if (ch === "[") { if (k) return false; k = true; } else if (ch === "]") k = false; } return b === 0 && !k; };
export function grepFilterArgs(input) {
  const a = [];
  for (const v of [".git", ".svn", ".hg", ".bzr"]) a.push("--glob", `!${v}`);
  if (typeof input?.glob === "string" && input.glob) {
    const parts = new Set();
    for (const u of input.glob.split(/\s+/)) for (const p of [u, ...u.split(","), ...splitOutsideBraces(u)]) if (p && !p.startsWith("!") && balanced(p)) parts.add(p);
    for (const u of parts) a.push("--glob", u);
  }
  if (typeof input?.type === "string" && input.type) a.push("--type", input.type);
  return a;
}
function rgFiles(dir, filt = []) {
  const opt = (argv0, timeout) => ({ encoding: "utf8", timeout, maxBuffer: 64 << 20, windowsHide: true, stdio: ["ignore", "pipe", "ignore"], ...(argv0 ? { argv0 } : {}) });
  for (const { cmd, args, argv0 } of rgCandidates()) {
    if (!existsSync(cmd)) continue;
    const v = spawnSync(cmd, [...args, "--version"], opt(argv0, 5000));
    if (v.status !== 0 || !/^ripgrep \d/.test(v.stdout || "")) continue;
    const r = spawnSync(cmd, [...args, "--files", "--hidden", ...filt, "--no-messages", "--null", "--", dir], opt(argv0, 8000));
    // 0 찾음, 1 없음, 2 일부 오류(읽지 못한 폴더는 Grep도 못 읽는다). 시간·출력 초과나 실행 실패는 판단 불가
    if (r.error || r.signal || ![0, 1, 2].includes(r.status ?? -1)) return { err: "검색 범위가 너무 넓거나 ripgrep 실행에 실패해 판단할 수 없다" };
    // 2인데 출력이 없으면 인자 오류(잘못된 glob 등)일 수 있다: 판단 불가
    if (r.status === 2 && !r.stdout) return { err: "ripgrep이 검색 조건을 거부해 판단할 수 없다(glob 확인)" };
    return { files: r.stdout.split("\0").filter(Boolean) };
  }
  return null;
}
function fileRisk(full) {
  if (secretName(canonPart(P.basename(full), 1))) return `비밀 파일(${full})`;
  const s = isSecretPath(full); return s === "env" || s === "cred" ? `비밀 파일(${full})` : null;
}
function dirSearchRisk(dir, filt = []) {
  const rg = rgFiles(dir, filt);
  if (rg?.err) return rg.err;
  if (rg) { for (const f of rg.files) { const why = fileRisk(P.resolve(dir, f)); if (why) return `${why}이 검색 대상에 들어간다`; } return null; }
  return statSync(dir).isDirectory() ? walkRisk(dir, { left: 20000 }) : fileRisk(dir);
}
// rg를 찾지 못했을 때: 무시 규칙을 쓰지 않고 숨김 파일까지 전부 본다(링크는 따라가지 않음, 크면 판단 불가)
function walkRisk(dir, budget) {
  let ents = []; try { ents = readdirSync(dir, { withFileTypes: true }); } catch { return null; }
  for (const e of ents) {
    if (--budget.left < 0) return "검색 범위가 너무 넓어 판단할 수 없다(ripgrep 없음)";
    const full = P.join(dir, e.name);
    if (e.isDirectory()) { const s = isSecretPath(full); if (s === "env" || s === "cred") return `비밀 폴더(${full})`; const why = walkRisk(full, budget); if (why) return why; }
    else { const why = fileRisk(full); if (why) return why; }
  }
  return null;
}
export function decideSearchTool(tool, input, cwd) {
  const base = P.resolve(nativePath(cwd || process.cwd()));
  const target = typeof input?.path === "string" && input.path ? P.resolve(base, toolPath(input.path)) : base;
  for (const q of [target, realish(target)]) { const s = isSecretPath(q); if (s === "env" || s === "cred") return D("deny", "비밀 파일·인증 정보는 검색하지 않는다"); }
  const g = tool === "Glob" ? input?.pattern : input?.glob;
  if (typeof g === "string" && g && searchGlobMayHitSecret(g)) return D("deny", "비밀 파일을 잡는 검색 글롭은 쓰지 않는다");
  if (tool === "Grep") {
    // 폴더든 파일이든 Grep과 같은 거르기(glob·type)로 rg가 고를 파일 목록을 받아 본다
    try { statSync(target); } catch { return NONE; }
    // Grep은 받은 경로 그대로 검색한다(링크 폴더면 상위 .gitignore 판단이 실제 경로와 다를 수 있음) → 둘 다 본다
    const filt = grepFilterArgs(input);
    let why = dirSearchRisk(target, filt);
    if (!why && realish(target) !== target) why = dirSearchRisk(realish(target), filt);
    if (why) return D("deny", `검색이 비밀 파일 내용을 출력할 수 있다: ${why}. 비밀 파일을 고르지 않는 glob이나 하위 폴더를 지정해 검색`);
  }
  return NONE;
}

// ── 작업 폴더 정책 파일 변조 감지(2026-12-12, PR #42 독립 검증 차단 1) ─────────────────────────────────────────
// Windows 관리 설정은 PC 전체에 걸리지 않게 훅만 등록하므로 저장소 .claude/settings.json(권한 규칙·작업 트리 가드 훅)도 적용된다.
// 에이전트가 그 파일이나 작업 트리 가드를 바꾸면(직접 수정·브랜치 전환) 그쪽 allow가 이 가드가 판정하지 않은 명령을 통과시킬 수 있다.
// 그래서 설치기가 병합된 커밋의 해시를 가드 옆 trusted.json({"files":{"상대 경로":"sha256(LF 기준)"}})에 두고, 작업 폴더의 같은 파일이
// 다르면 엄격 모드로 판정한다: deny는 그대로, 나머지는 모두 ask(실측: 훅의 ask는 다른 훅의 allow와 allow 규칙보다 우선한다).
// 파일이 없으면 그 파일이 정한 규칙·훅도 없으므로 변조로 보지 않는다. trusted.json이 없으면(클라우드·저장소 훅) 이 검사를 하지 않는다.
const lfSha = (buf) => createHash("sha256").update(Buffer.from(buf.toString("binary").replace(/\r\n/g, "\n"), "binary")).digest("hex");
export function policyDrift(req, trustPath = GUARD_DIR && nodePath.join(GUARD_DIR, "trusted.json")) {
  if (!trustPath || !existsSync(trustPath)) return null;
  let files;
  try { files = JSON.parse(readFileSync(trustPath, "utf8")).files; } catch { return "trusted.json"; }
  if (!files || typeof files !== "object") return "trusted.json";
  const dir = process.env.CLAUDE_PROJECT_DIR || req?.cwd;
  if (!dir) return null;
  for (const [rel, want] of Object.entries(files)) {
    if (typeof rel !== "string" || rel.includes("..")) return "trusted.json";
    const p = P.join(P.resolve(nativePath(dir)), ...rel.split("/"));
    let buf;
    try { buf = readFileSync(p); } catch (e) { if (e?.code === "ENOENT") continue; return rel; }
    if (lfSha(buf) !== want) return rel;
  }
  return null;
}
// 설치 기록(trusted.json의 commit)으로 자동 진단 문구를 만든다(2026-12-16). 네트워크·작업 폴더 git 실행 없이 파일만 읽는다.
function driftDiagnosis(drift, trustPath = GUARD_DIR && nodePath.join(GUARD_DIR, "trusted.json")) {
  let commit = "";
  try { commit = String(JSON.parse(readFileSync(trustPath, "utf8")).commit ?? "").slice(0, 12); } catch { /* 없음 */ }
  return `설치본 ${commit || "알 수 없음"}과 작업 폴더의 ${drift}가 다르다. 흔한 원인: 작업 폴더가 그 뒤에 병합된 vercel을 받았는데 PC 설치본이 갱신되지 않음(설치 실패 포함). 진단: mju-run doctor`;
}
// 엄격 모드 확인 카드: 설치된 가드가 판정하지 않은 동작만 여기로 온다(아래 hookResponse).
const strictAsk = (drift, target) => ({ hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "ask", permissionDecisionReason: `MJU-GUARD ask: [승인 필요] 정책 불일치 중 설치본이 판정하지 않은 동작\n• 실제 변경 대상: ${String(target).slice(0, 300)}\n• 원인: ${driftDiagnosis(drift)}\n• 위험: 바뀐 작업 폴더 규칙이 검사 없이 이 동작을 허용할 수 있다(읽기·검색·설치본 허용 목록 안의 명령은 불일치 중에도 확인 없이 진행된다)\n• 되돌리기: 병합된 정책을 설치(install-managed.ps1 -Apply, UAC 1회)하면 이 확인이 사라진다\n• 권장: 무엇을 하는 호출인지 분명하지 않으면 거부` } });

// 정책 불일치(drift) 중의 판정(2026-12-16 소유자 지시: 불일치가 안전한 읽기 전용 작업까지 일괄 차단하지 않게).
// 이전에는 deny가 아닌 모든 호출을 ask로 바꿔, PC 설치본이 vercel보다 뒤처지면 파일 읽기·검색·테스트까지 전부 확인 창이 됐다(실측).
// 불일치의 위험은 "바뀐 작업 폴더 규칙(allow)이 설치된 가드가 판정하지 않은 동작을 통과시키는 것"뿐이다. 그래서
//  · 설치된 가드 자신의 판정(deny·ask·allow·rewrite)은 그대로 쓴다. 그 판정은 작업 폴더의 정책 파일을 읽지 않는다.
//  · Read·Grep·Glob은 가드가 비밀 파일을 이미 거부하므로 판정 없음 그대로(일반 읽기 규칙).
//  · Edit·Write류는 보호 경로(.claude·.github·.git·prisma/migrations·.env·설정 파일)만 ask, 나머지는 판정 없음 그대로.
//  · 설치된 가드가 판정하지 않은 셸·PowerShell 명령만 ask(작업 폴더 allow 규칙이 통과시킬 수 있는 유일한 경로).
export function driftDecision(req, res, drift) {
  const d = res?.hookSpecificOutput?.permissionDecision;
  if (d === "deny" || d === "ask" || d === "allow") return res;
  const tool = req.tool_name;
  const target = req.tool_input?.command ?? req.tool_input?.file_path ?? req.tool_input?.notebook_path ?? req.tool_input?.path ?? req.tool_input?.pattern ?? "";
  if (SEARCH_TOOLS.has(tool) || tool === "Read") return res;
  if (FILE_TOOLS.has(tool)) {
    const fp = req.tool_input?.file_path ?? req.tool_input?.notebook_path;
    if (typeof fp !== "string" || !fp) return strictAsk(drift, target);
    let abs;
    try { abs = P.resolve(nativePath(req.cwd || process.cwd()), toolPath(fp)); } catch { return strictAsk(drift, target); }
    return isProtectedWrite(abs) || isProtectedWrite(realish(abs)) ? strictAsk(drift, target) : res;
  }
  return strictAsk(drift, target);
}

export function sessionBrief(req, trustPath = GUARD_DIR && nodePath.join(GUARD_DIR, "trusted.json")) {
  const drift = (() => { try { return policyDrift(req, trustPath); } catch { return null; } })();
  if (!drift) return null;
  return { hookSpecificOutput: { hookEventName: "SessionStart", additionalContext: `MJU-GUARD 정책 불일치: ${driftDiagnosis(drift, trustPath)}. 영향: 설치본이 판정하지 않은 셸 명령과 보호 경로 쓰기만 확인 창이 되고, 읽기·검색·설치본 허용 명령·일반 파일 편집은 그대로 진행된다. 할 일: mju-run doctor로 원인을 확인하고, 설치 갱신(소유자 PC: git pull --ff-only origin vercel 뒤 install-managed.ps1 -Apply, UAC 1회)이 필요하면 다른 소유자 조작과 묶어 한 번에 요청한다` } };
}

export function hookResponse(req) {
  if (!req || !inProjectScope(req)) return null;
  // 세션 시작 브리핑(2026-12-16, YachtLab harness-start 재사용): 정책 불일치를 첫 확인 창이 아니라 시작 때 에이전트에게 알려,
  // 원인 진단·소유자 조작을 한 번에 묶게 한다. 불일치가 없으면 아무것도 내지 않는다. 판정은 바꾸지 않는다.
  if (req.hook_event_name === "SessionStart") return sessionBrief(req);
  if (req.hook_event_name && req.hook_event_name !== "PreToolUse") return null; // 감사 기록 전용 이벤트(main에서 기록)
  const tool = req.tool_name;
  if (!FILE_TOOLS.has(tool) && !SEARCH_TOOLS.has(tool) && tool !== "Bash" && tool !== "PowerShell") return null;
  const res = judge(req);
  const drift = policyDrift(req);
  if (drift) return driftDecision(req, res, drift);
  return res;
}

// ── 감사 기록(2026-12-16 소유자 지시: 판단 근거와 실행 결과를 남긴다) ───────────────────────────────────────────
// 훅 이벤트마다 한 줄(JSONL): PreToolUse(가드 판정과 근거), PermissionRequest(사람에게 간 확인 창), PermissionDenied(auto 분류기 거부),
// PostToolUse·PostToolUseFailure(실행 결과). 출력 내용은 남기지 않고(개인정보·비밀값) 길이·중단 여부·종료 코드만 남긴다. 명령·경로는
// 비밀값 형태를 가리고 400자로 자른다. 각 줄은 앞 줄의 SHA-256(prev)과 자기 내용의 SHA-256(h)을 담아 중간 삭제·수정이 드러난다.
// 위치: MJU_GUARD_AUDIT_DIR(테스트) > Windows %LOCALAPPDATA%\mju-guard\audit > /var/log/mju-guard(쓸 수 있으면) > ~/.local/state/mju-guard.
// 이 폴더 쓰기는 셸·파일 도구 모두 보호 경로(가드 deny)다. 기록 실패는 판정에 영향을 주지 않는다.
const AUDIT_SECRET = [/\b(gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})\b/g, /\bsk-(ant-)?[A-Za-z0-9_-]{16,}\b/g, /\b(sk|rk)_(live|test)_[A-Za-z0-9]{12,}\b/g, /\bsb_secret_[A-Za-z0-9_-]{12,}\b/g, /\b(AKIA|ASIA)[0-9A-Z]{16}\b/g, /\bAIza[0-9A-Za-z_-]{30,}\b/g, /\bxox[abposr]-[A-Za-z0-9-]{10,}\b/g, /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g, /\b(postgres(ql)?|mysql|mongodb(\+srv)?|redis):\/\/[^\s:/@]+:[^\s@]+@/gi, /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(-----END [A-Z ]*PRIVATE KEY-----|$)/g, /\b([A-Z0-9_]*(SECRET|TOKEN|PASSWORD|PASSWD|API_KEY|PRIVATE_KEY|SERVICE_ROLE_KEY|DATABASE_URL)[A-Z0-9_]*\s*[:=]\s*)["']?[^\s"']{8,}/g];
export function auditRedact(s, max = 400) {
  let t = String(s ?? "");
  for (const re of AUDIT_SECRET) t = t.replace(re, (m, p1) => (typeof p1 === "string" && /[:=]\s*$/.test(p1) ? `${p1}<REDACTED>` : "<REDACTED>"));
  // 형식을 모르는 토큰도 자리로 가린다: `--token <값>`·`--token=<값>`·`Bearer <값>`·`Authorization: token <값>`(독립 검증 N4)
  t = t.replace(/(--(?:token|password|secret|api-key)(?:=|\s+)|\b(?:Bearer|token|Basic)\s+)(["']?)[^\s"']{8,}/gi, "$1$2<REDACTED>");
  return t.length > max ? `${t.slice(0, max)}…(+${t.length - max})` : t;
}
// read: 읽는 쪽(mju-run audit). 세션 격리 안에서는 /var/log가 읽기 전용이라 쓰기 검사로 고르면 훅(격리 밖)이 남긴 기록을 못 찾는다(2026-12-21 실측).
export function auditDir({ read = false, system = "/var/log/mju-guard" } = {}) {
  if (process.env.MJU_GUARD_AUDIT_DIR) return process.env.MJU_GUARD_AUDIT_DIR;
  if (read && process.platform !== "win32" && existsSync(system)) return system;
  if (process.platform === "win32") return P.join(process.env.LOCALAPPDATA || P.join(homedir(), "AppData", "Local"), "mju-guard", "audit");
  try { accessSync("/var/log", fsConstants.W_OK); return "/var/log/mju-guard"; } catch { /* root 아님 */ }
  return P.join(homedir(), ".local", "state", "mju-guard");
}
const sha256 = (s) => createHash("sha256").update(s).digest("hex");
let guardHash12 = null;
function guardVersion() {
  if (guardHash12 === null) { try { guardHash12 = sha256(readFileSync(fileURLToPath(import.meta.url))).slice(0, 12); } catch { guardHash12 = ""; } }
  return guardHash12;
}
function lastLineHash(file) {
  let fd;
  try {
    fd = openSync(file, "r");
    const size = fstatSync(fd).size;
    if (!size) return "";
    const len = Math.min(size, 65536);
    const buf = Buffer.alloc(len);
    readSync(fd, buf, 0, len, size - len);
    const lines = buf.toString("utf8").split("\n").filter(Boolean);
    return lines.length ? sha256(lines[lines.length - 1]) : "";
  } catch { return ""; } finally { if (fd !== undefined) try { closeSync(fd); } catch { /* 무시 */ } }
}
function summarizeInput(req) {
  const i = req?.tool_input ?? {};
  if (typeof i.command === "string") return auditRedact(i.command);
  const p = i.file_path ?? i.notebook_path ?? i.path;
  const extra = [i.pattern, i.glob].filter((x) => typeof x === "string").join(" ");
  return auditRedact([p, extra].filter(Boolean).join(" ") || Object.keys(i).join(","), 400);
}
function summarizeResult(req) {
  const r = req?.tool_response;
  if (r === undefined || r === null) return req?.error ? { error: auditRedact(req.error, 200) } : null;
  if (typeof r !== "object") return { len: String(r).length };
  const out = {};
  for (const k of ["exitCode", "exit_code", "returnCode", "code", "interrupted", "success", "isError", "is_error"]) if (k in r && (typeof r[k] !== "object")) out[k] = r[k];
  if (typeof r.stdout === "string") out.stdoutLen = r.stdout.length;
  if (typeof r.stderr === "string") out.stderrLen = r.stderr.length;
  return out;
}
export function auditRecord(req, res, now = new Date()) {
  const ev = req?.hook_event_name || "PreToolUse";
  const o = res?.hookSpecificOutput;
  /** @type {Record<string, any>} */
  const rec = {
    v: 1, t: now.toISOString(), ev, sid: req?.session_id ?? null, tuid: req?.tool_use_id ?? null, tool: req?.tool_name ?? null,
    mode: req?.permission_mode ?? null, cwd: req?.cwd ? auditRedact(req.cwd, 200) : null, input: summarizeInput(req), guard: guardVersion(),
  };
  if (ev === "PreToolUse") {
    rec.decision = o ? (o.updatedInput ? "rewrite" : o.permissionDecision) : "none";
    rec.reason = o?.permissionDecisionReason ? auditRedact(o.permissionDecisionReason.replace(/^MJU-GUARD \w+: /, ""), 600) : "가드 판정 없음(규칙·auto 분류기·사람이 정함)";
    if (o?.updatedInput?.command) rec.rewritten = auditRedact(o.updatedInput.command);
    const drift = (() => { try { return policyDrift(req); } catch { return null; } })();
    if (drift) rec.drift = drift;
  } else if (ev === "PostToolUse" || ev === "PostToolUseFailure") {
    rec.result = summarizeResult(req);
    rec.ok = ev === "PostToolUse" && !(rec.result && (rec.result.interrupted === true || rec.result.isError === true || rec.result.is_error === true));
  } else if (ev === "PermissionDenied") {
    rec.reason = auditRedact(req?.reason ?? req?.permission_decision_reason ?? "", 600);
  } else if (ev === "PermissionRequest") {
    rec.reason = auditRedact(req?.permission_decision_reason ?? req?.reason ?? "", 600);
    if (Array.isArray(req?.permission_suggestions)) rec.suggestions = req.permission_suggestions.length;
  }
  return rec;
}
export function writeAudit(req, res, dir = auditDir(), now = new Date()) {
  try {
    if (!dir) return false;
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const file = P.join(dir, `audit-${now.toISOString().slice(0, 10)}.jsonl`);
    const rec = auditRecord(req, res, now);
    rec.prev = lastLineHash(file);
    const body = JSON.stringify(rec);
    const line = `${body.slice(0, -1)},"h":"${sha256(body)}"}`;
    appendFileSync(file, `${line}\n`, { mode: 0o600 });
    return true;
  } catch { return false; }
}
export function listAuditFiles(dir) { try { return readdirSync(dir).filter((f) => /^audit-\d{4}-\d{2}-\d{2}\.jsonl$/.test(f)).sort(); } catch { return []; } }
// 기록 검증: 각 줄의 h가 내용과 맞는지, prev가 앞선 어떤 줄의 해시인지(동시 훅으로 갈래가 생길 수 있어 집합으로 본다).
export function verifyAuditLines(lines) {
  const seen = new Set([""]);
  const bad = [];
  lines.forEach((line, k) => {
    let rec; try { rec = JSON.parse(line); } catch { bad.push({ line: k + 1, why: "JSON 아님" }); return; }
    const { h, ...rest } = rec;
    const body = JSON.stringify(rest);
    if (h !== sha256(body)) bad.push({ line: k + 1, why: "내용 해시 불일치(수정됨)" });
    else if (!seen.has(rec.prev)) bad.push({ line: k + 1, why: "앞 줄 해시를 찾지 못함(중간 삭제·순서 변경)" });
    seen.add(sha256(line));
  });
  return bad;
}
function judge(req) {
  if (SEARCH_TOOLS.has(req.tool_name)) {
    const r = decideSearchTool(req.tool_name, req.tool_input, req.cwd);
    return r.decision === "deny" ? { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: `MJU-GUARD deny: ${r.reason}` } } : null;
  }
  if (FILE_TOOLS.has(req.tool_name)) {
    const r = decideFileTool(req.tool_name, req.tool_input?.file_path ?? req.tool_input?.notebook_path, req.cwd);
    if (r.decision !== "deny" && r.decision !== "ask") return null;
    const out = { hookEventName: "PreToolUse", permissionDecision: r.decision, permissionDecisionReason: r.decision === "ask" ? `MJU-GUARD ask: ${askCard(r.reason, String(req.tool_input?.file_path ?? ""))}` : `MJU-GUARD deny: ${r.reason}` };
    return { hookSpecificOutput: out };
  }
  if (req.tool_name !== "Bash" && req.tool_name !== "PowerShell") return null;
  const command = req.tool_input?.command;
  if (typeof command !== "string" || !command.trim()) return null;
  const ctx = { cwd: req.cwd };
  let r;
  // 판정 중 오류: 운영 DB·배포 실행 흔적이 있으면 확인(fail-closed), 아니면 종전처럼 판정 없음
  try { r = req.tool_name === "PowerShell" ? decidePowerShell(command, ctx) : decideFull(command, ctx); } catch { r = failClosed(NONE, command); }
  if (!r.decision || r.decision === "filter") return null;
  if (req.tool_name === "Bash" && r.decision === "ask" && brokerActive() && brokerOnly(command)) r = brokeredAskDeny(r.reason);
  const out = { hookEventName: "PreToolUse", permissionDecision: r.decision };
  if (r.decision === "ask") out.permissionDecisionReason = `MJU-GUARD ask: ${askCard(r.reason, command)}`;
  else if (r.rewritten) { out.permissionDecisionReason = `MJU-GUARD rewrite: ${r.reason}\n실행할 명령: ${r.rewritten}`; out.updatedInput = { ...req.tool_input, command: r.rewritten }; }
  else out.permissionDecisionReason = `MJU-GUARD ${r.decision}: ${r.reason}`;
  return { hookSpecificOutput: out };
}
// 중개자 경유 명령의 확인(ask)은 헛확인 창이다(2026-12-22 실측: 소유자가 Allow를 눌렀는데 owner-approval.yml dispatch가
// "MJU-BROKER 거부"). 격리 안의 gh api·git push|fetch|pull|ls-remote는 중개자가 실행하고, 중개자는 가드를 다시 돌려 allow만
// 실행한다(사람의 Allow는 중개자에 전달되지 않는다). 그래서 격리 세션에서는 그런 단일 명령의 ask를 처음부터 거부로 바꾸고
// 허용된 경로를 안내한다. 판정을 넓히지 않는다(실행되던 것이 막히지 않는다). Allow 전달은 경계 변경이라 소유자 결정.
// 복합 명령은 ask를 그대로 둔다(격리 안에서 도는 다른 부분은 Allow로 실행될 수 있다). PC(중개자 없음)는 바뀌지 않는다.
/** 단일 중개 대상 명령인가(순수). */
export function brokerOnly(command) {
  const c = String(command ?? "").trim();
  if (/[;&|`\n]|\$\(/.test(c)) return false;
  // gh variable: 격리 안의 gh는 중개자 대행(netbin/gh)이고 중개자는 gh api만 실행한다. 확인해도 실행되지 않으므로 같이 거부+안내.
  return /^(gh\s+(api|variable)|git\s+(push|fetch|pull|ls-remote))(\s|$)/.test(c);
}
/** 이 세션의 네트워크 명령을 중개자가 실행하는가. MJU_GUARD_BROKER=on|off는 시험용(off는 지금까지의 ask로 돌아갈 뿐이다). */
export function brokerActive(env = process.env) {
  if (env.MJU_GUARD_BROKER === "on") return true;
  if (env.MJU_GUARD_BROKER === "off") return false;
  return process.platform === "linux" && existsSync("/opt/mju/mju-broker.mjs") && !existsSync("/etc/mju/sandbox-off");
}
export function brokeredAskDeny(reason) {
  return {
    decision: "deny",
    reason: `확인이 필요한 네트워크 명령은 이 세션에서 실행되지 않는다: 중개자는 가드가 허용한 명령만 실행하고, 확인 창의 Allow는 중개자에 전달되지 않는다(눌러도 MJU-BROKER 거부). 원래 확인 사유: ${String(reason ?? "").split("\n")[0].slice(0, 200)}. 대체: 병합·승인 요청은 실행기(auto-merge.yml을 vercel에서 dispatch, 허용)가 만들게 하고, 소유자만 할 수 있는 조작(승인·실행 취소·설정)은 소유자 조작 목록에 Actions 링크와 함께 올린다. 우회하지 않는다`,
  };
}
// 세션 격리의 네트워크 중개자(HARDENING.md)가 죽었으면 다시 띄운다. 가드 훅은 관리 설정의 고정 명령이라 격리 밖에서 돈다
// (mju-shell.sh). 확인은 pid 파일 하나라 싸다. 실패해도 판정에는 영향이 없다(중개자가 없으면 격리 안의 네트워크 명령만 실패).
export function ensureBroker() {
  const broker = "/opt/mju/mju-broker.mjs";
  if (process.platform !== "linux" || process.env.MJU_SANDBOXED || !existsSync(broker) || existsSync("/etc/mju/sandbox-off")) return;
  try { const pid = Number(readFileSync("/run/mju/broker.pid", "utf8")); if (pid > 0) { process.kill(pid, 0); if (existsSync("/run/mju/broker.sock")) return; } } catch { /* 다시 띄운다 */ }
  try { spawnSync(process.execPath, [broker, "ensure"], { stdio: "ignore", timeout: 4000 }); } catch { /* 무시 */ }
}
// ── 답이 없는 확인 창은 자동 보류(2026-12-21 소유자 지시: 승인 대기 하나로 전체가 멈추지 않게, PERMISSIONS.md 12장) ──────────────
// 확인 창(PermissionRequest)이 뜨면 사람이 답할 때까지 스레드가 멈추고, 다른 세션은 대신 답하거나 멈출 수 없다(7-4). 클라우드 설치본
// (/opt/mju)은 HOLD_SECONDS 동안 사람의 답을 기다린 뒤 **거부**로 답한다. 사람이 먼저 답하면 그 답이 쓰인다. PC 설치본은 기다리지
// 않는다(사람이 앞에 있다). 훅 명령 문자열은 그대로다: mju-shell.sh는 글자가 정확히 같은 고정 훅만 격리 밖에서 실행한다.
// `--hold-seconds N`은 시험용이다.
// 허용은 절대 내지 않는다: 확인 대상은 그대로 확인 대상이고, 답이 없을 때의 결과만 "무한 대기"에서 "실행 안 함 + 보류"로 바뀐다.
export const HOLD_SECONDS = 600; // 관리 설정 PermissionRequest 훅의 timeout(660)보다 짧아야 한다(managedSettings.test.ts)
const HOLD_SKIP = new Set(["AskUserQuestion", "ExitPlanMode"]); // 권한이 아니라 질문·계획 확인
export function holdSeconds(argv, dir = GUARD_DIR) {
  const k = argv.indexOf("--hold-seconds");
  if (k >= 0 && /^\d{1,3}$/.test(argv[k + 1] ?? "")) return Math.min(Number(argv[k + 1]), HOLD_SECONDS);
  return dir === "/opt/mju" ? HOLD_SECONDS : 0;
}
export function holdResponse(req, seconds) {
  if (!seconds || req?.hook_event_name !== "PermissionRequest" || HOLD_SKIP.has(req?.tool_name) || !inProjectScope(req)) return null;
  const wait = seconds >= 60 ? `${Math.round(seconds / 60)}분` : `${seconds}초`;
  return { hookSpecificOutput: { hookEventName: "PermissionRequest", decision: { behavior: "deny", message: `MJU-GUARD hold: 소유자가 ${wait} 동안 답하지 않아 이 호출만 보류했다(실행 안 됨, 소유자의 거절이 아니다). 같은 호출을 다시 시도하거나 다른 방법으로 우회하지 않는다. 할 일: ① 저장소가 허용하는 방식(Write·Edit 도구, mju-run)이 있으면 그것으로 한다 ② 없으면 작업 기록 wait(user_action)와 보고의 "사용자가 할 일"에 명령·목적·영향을 한 줄로 남긴다 ③ 이 단계가 필요 없는 작업을 계속한다. 소유자가 돌아와 지시하면 그때 다시 실행한다` } } };
}
async function main() {
  let input = "";
  for await (const chunk of process.stdin) input += chunk;
  let req;
  try { req = JSON.parse(input); } catch { return; }
  if (req?.hook_event_name === "PreToolUse" && req?.tool_name === "Bash") ensureBroker();
  const res = hookResponse(req);
  if (res) process.stdout.write(JSON.stringify(res) + "\n");
  // 감사 기록은 판정을 내보낸 뒤에 남긴다(실패해도 판정은 그대로). 등록 프로젝트 밖(PC의 다른 프로젝트)은 남기지 않는다.
  try { if (inProjectScope(req)) writeAudit(req, res); } catch { /* 기록 실패 무시 */ }
  const seconds = holdSeconds(process.argv);
  const held = holdResponse(req, seconds);
  if (!held) return;
  await new Promise((r) => setTimeout(r, seconds * 1000)); // 사람이 먼저 답하면 CLI가 이 훅을 끝내거나 결과를 버린다
  process.stdout.write(JSON.stringify(held) + "\n");
  try { writeAudit({ ...req, hook_event_name: "PermissionHold" }, null); } catch { /* 기록 실패 무시 */ }
}

// fileURLToPath: Windows에서 URL.pathname("/C:/Program%20Files/…")은 실제 경로가 아니어서 가드가 아무 판정도 하지 않았다.
const isMain = (() => { try { return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url)); } catch { return false; } })();
if (isMain) {
  main().catch(() => { /* 판정 없음: 규칙과 모드가 결정 */ }).finally(() => process.exit(0));
}
