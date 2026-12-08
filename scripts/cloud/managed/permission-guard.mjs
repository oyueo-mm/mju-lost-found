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

import { execFileSync } from "node:child_process";
import { realpathSync } from "node:fs";

const REPO = "oyueo-mm/mju-lost-found";
const PROTECTED_BRANCHES = new Set(["vercel", "main"]);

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
  [/(^|\/)(secrets|variables)(\/|$)/, "시크릿·변수 변경은 소유자가 한다"],
  [/(^|\/)(collaborators|invitations)(\/|$)/, "협업자 변경은 소유자가 한다"],
  [/\/actions\/permissions(\/|$)|\/actions\/oidc(\/|$)|^repos\/[^/]+\/[^/]+\/(hooks|keys|autolinks|transfer|topics|vulnerability-alerts|automated-security-fixes|private-vulnerability-reporting)(\/|$)/, "저장소 보안 설정 변경은 소유자가 한다"],
  [/^repos\/[^/]+\/[^/]+$/, "저장소 설정 변경·삭제는 소유자가 한다"],
  [/\/git\/refs\/heads\/(vercel|main)$/, "vercel·main 참조 변경은 소유자가 한다"],
  [/\/actions\/workflows\/(deploy-production|rollback-production)[^/]*\/(dispatches|enable|disable)$/, "Production 배포·롤백 워크플로 실행은 소유자가 한다"],
];
const ASK_ENDPOINTS = [
  [/\/actions\/workflows\/[^/]+\/(dispatches|enable|disable)$|^repos\/[^/]+\/[^/]+\/dispatches$/, "워크플로 실행·설정은 확인이 필요하다"],
  [/\/actions\/(runs|jobs)\/[^/]+\/(rerun|rerun-failed-jobs|cancel|force-cancel)$/, "워크플로 재실행·취소는 확인이 필요하다(배포 워크플로일 수 있음)"],
  [/\/ccr\/auto_merge$/, "자동 병합은 merge-watch.mjs enable(적격 검사 포함)로 켠다"],
  [/\/git\/refs\//, "원격 참조 변경은 확인이 필요하다"],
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

export function classifyGhApi(args) {
  const { method, endpoint, fields } = parseGhApi(args);
  if (!endpoint) return NONE;
  if (method === "GET" || method === "HEAD") {
    if (/^graphql$/.test(endpoint)) return NONE;
    return D("allow", "GitHub 조회(GET)");
  }
  if (endpoint.includes("$")) return D("ask", "대상 경로를 알 수 없는 GitHub 쓰기 요청");
  for (const [re, why] of OWNER_ONLY_ENDPOINTS) if (re.test(endpoint)) return D("deny", why);
  if (/(^|\/)pulls\/[^/]+\/reviews$/.test(endpoint) && /^approve$/i.test(fields.event ?? "")) return D("deny", "리뷰 승인은 소유자가 한다");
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

export function classifyGh(args) {
  const sub = args[0];
  const rest = args.slice(1);
  if (sub === "api") return classifyGhApi(rest);
  if (sub === "secret" || sub === "variable") return D("deny", "시크릿·변수는 소유자가 관리한다");
  if (sub === "auth" && rest[0] === "token") return D("deny", "토큰 출력은 시크릿 접근이다");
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

function currentBranch(cwd) {
  if (!cwd) return null;
  try {
    // 훅 입력의 cwd에서 현재 브랜치를 읽는다(읽기 전용).
    return execFileSync("git", ["rev-parse", "--abbrev-ref", "HEAD"], { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 3000 }).trim();
  } catch { return null; }
}

export function classifyGitPush(args, ctx = {}) {
  let force = false, del = false, mirror = false, dry = false;
  const pos = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === "--") { pos.push(...args.slice(i + 1)); break; }
    if (/^--force(-with-lease|-if-includes)?(=|$)/.test(a)) { force = true; continue; }
    if (a === "--delete") { del = true; continue; }
    if (a === "--mirror" || a === "--all" || a === "--branches" || a === "--prune") { mirror = true; continue; }
    if (a === "-n" || a === "--dry-run") { dry = true; continue; }
    if (/^(-o|--push-option|--repo|--receive-pack|--exec)$/.test(a)) { i++; continue; }
    if (/^--/.test(a)) continue;
    if (/^-[A-Za-z]+$/.test(a)) { if (a.includes("f")) force = true; if (a.includes("d")) del = true; if (a.includes("n")) dry = true; continue; }
    pos.push(a);
  }
  if (dry) return D("allow", "git push --dry-run(실제 전송 없음)");
  if (force) return D("ask", "강제 Push는 승인이 필요하다");
  if (del) return D("ask", "원격 브랜치 삭제는 승인이 필요하다");
  if (mirror) return D("ask", "--mirror/--all/--prune Push는 확인이 필요하다");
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
    if (dst === "HEAD" || (colon < 0 && r === "HEAD")) { const b = ctx.branch !== undefined ? ctx.branch : currentBranch(ctx.cwd); if (!b) return NONE; dst = b; }
    dsts.push(dst.replace(/^refs\/heads\//, ""));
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
export function classifyScript(script, args) {
  const s = script.replace(/^\.\//, "");
  const has = (f) => args.includes(f);
  if (s === "scripts/deployments/deploy.mjs") return args[0] === "production" ? D("ask", "Production 배포는 승인이 필요하다") : NONE;
  if (s === "scripts/deployments/rollback.mjs") return has("--dry-run") ? D("allow", "롤백 dry-run(조회만)") : D("ask", "Production 롤백은 승인이 필요하다");
  if (s === "scripts/db/approved-operation.mjs") return D("ask", "운영 DB 작업은 승인이 필요하다");
  if (s === "scripts/deployments/record.mjs") return D("ask", "배포 이력 기록은 운영 DB 쓰기다");
  if (s === ".github/tools/setup/delivery-setup.mjs") {
    if (args.some((a) => ["--apply", "first-preview", "restore"].includes(a))) return D("deny", "GitHub 보호 설정 적용은 소유자 터미널에서 한다");
    return D("allow", "설정 스크립트 dry-run(조회만)");
  }
  if (s === "scripts/ci/dependabot-cleanup.mjs") return has("--apply") ? D("ask", "Dependabot PR 닫기는 확인이 필요하다") : D("allow", "dry-run");
  return NONE;
}
const NPM_SCRIPTS = { "operations:production": "scripts/db/approved-operation.mjs", "deployments:record": "scripts/deployments/record.mjs" };

const DB_CLIENTS = new Set(["psql", "pg_dump", "pg_dumpall", "pg_restore", "pgcli"]);
// 파이프 안에서 함께 써도 allow를 막지 않는 순수 필터(파일 인자 없이 표준 입력만 읽을 때)
const FILTERS = new Set(["head", "tail", "jq", "grep", "wc", "sort", "uniq", "cut", "tr", "cat", "column", "nl", "true"]);

export function classifySegment(rawWords, ctx = {}) {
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
  if (DB_CLIENTS.has(base)) return D("ask", "DB 클라이언트 접속은 승인 절차를 따른다");
  if (base === "node" || base === "bun") {
    const i = a.findIndex((x) => !/^-/.test(x));
    if (i >= 0) return classifyScript(a[i], a.slice(i + 1));
    return NONE;
  }
  if (base === "npm" && (a[0] === "run" || a[0] === "run-script") && NPM_SCRIPTS[a[1]]) return classifyScript(NPM_SCRIPTS[a[1]], a.slice(2));
  if ((base === "bash" || base === "sh" || base === "zsh") && a[0] === "-c" && a[1] !== undefined) return { ...decide(a[1], ctx), nested: true };
  if (base === "eval") return { ...decide(a.join(" "), ctx), nested: true };
  if (FILTERS.has(base)) return D("filter", "");
  return NONE;
}

const RANK = { deny: 3, ask: 2 };
export function decide(command, ctx = {}) {
  let parsed;
  try { parsed = parseShell(String(command)); } catch { return NONE; }
  const results = parsed.segments.map((s) => ({ seg: s, r: classifySegment(s.words, ctx) }));
  for (const sub of parsed.substs) results.push({ seg: { words: [], redirects: [] }, r: { ...decide(sub, ctx), nested: true } });
  // deny > ask
  let worst = null;
  for (const { r } of results) if (RANK[r.decision] && (!worst || RANK[r.decision] > RANK[worst.decision])) worst = r;
  if (worst) return D(worst.decision, worst.reason);
  // allow: 모든 단순 명령이 가드 허용 또는 필터이고, 가드 허용이 하나 이상, 치환·변수·파일 리다이렉션·해석 실패 없음
  if (parsed.unsafe || parsed.hasVar || parsed.substs.length) return NONE;
  const fileRedirect = parsed.segments.some((s) => s.redirects.some((r) => !(r.target === "/dev/null" || /^&?\d$|^-$/.test(r.target) || r.op === "<<" || r.op === "<<-" || r.op === "<<<" || /&$/.test(r.op) && /^\d$/.test(r.target))));
  if (fileRedirect) return NONE;
  const allowed = results.filter(({ r }) => r.decision === "allow");
  if (!allowed.length) return NONE;
  const ok = results.every(({ seg, r }) => r.decision === "allow" || (r.decision === "filter" && filterOnStdin(seg.words)));
  if (!ok) return NONE;
  return D("allow", allowed.map(({ r }) => r.reason).filter((v, i, arr) => arr.indexOf(v) === i).join(", "));
}
// 필터가 파일을 직접 읽지 않을 때만(파이프 입력 처리) 함께 허용한다. 파일 읽기는 권한 규칙(Read 규칙)이 판단한다.
function filterOnStdin(words) {
  const { words: w } = normalize(words);
  const [h, ...a] = w;
  if (h === "jq") return a.filter((x) => !/^-/.test(x)).length <= 1;
  if (h === "grep") return a.filter((x) => !/^-/.test(x)).length <= 1 && !a.some((x) => /^-[a-zA-Z]*r|^--recursive/.test(x));
  if (h === "true") return true;
  return a.every((x) => /^-/.test(x) || /^\d+$/.test(x));
}

// ── 훅 진입점 ───────────────────────────────────────────────────────────────────────────────────────────────
async function main() {
  let input = "";
  for await (const chunk of process.stdin) input += chunk;
  let req;
  try { req = JSON.parse(input); } catch { return; }
  if (req.tool_name !== "Bash") return;
  const command = req.tool_input?.command;
  if (typeof command !== "string" || !command.trim()) return;
  const r = decide(command, { cwd: req.cwd });
  if (!r.decision || r.decision === "filter") return;
  process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: r.decision, permissionDecisionReason: `MJU-GUARD ${r.decision}: ${r.reason}` } }) + "\n");
}

const isMain = (() => { try { return realpathSync(process.argv[1]) === realpathSync(new URL(import.meta.url).pathname); } catch { return false; } })();
if (isMain) {
  main().catch(() => { /* 판정 없음: 규칙과 모드가 결정 */ }).finally(() => process.exit(0));
}
