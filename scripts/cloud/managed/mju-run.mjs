#!/usr/bin/env node
// mju-run: MJU Find 명령 실행 하네스(2026-12-12). 셸을 거치지 않고(argv 실행) 권한 가드와 같은 판정 엔진으로 단계마다 다시
// 판정한 뒤 실행한다. 복합 셸·변수·반복문 때문에 생기는 확인 창을 없애고, 소유자 커밋·Push 규칙을 도구가 지킨다.
// 클라우드: Setup script가 /opt/mju/mju-run.mjs 와 /usr/local/bin/mju-run 으로 고정 설치(같은 폴더의 고정 가드를 쓴다).
// 로컬: node scripts/cloud/managed/mju-run.mjs …
//
//   mju-run check [--ps] -- <명령…>           판정만(실행 안 함): ALLOW·REWRITE·DENY·ASK·NONE과 사유, 다시 쓴 명령
//   mju-run commit (-F <파일> | -m <메시지>) -- <파일…>
//        claude/* 브랜치에서만. 적은 파일만 staging(이미 staging된 다른 파일이 있으면 중단), staging 결과가 목록과 같은지 확인,
//        추가된 줄의 비밀값·개인정보 패턴 검사(값은 출력하지 않음, 걸리면 staging을 되돌리고 중단), 커밋, 새 SHA 출력.
//   mju-run push [--branch claude/<이름>]
//        현재 claude/* 브랜치를 `git push -u origin <브랜치>`(강제 없음). 원격이 앞서 있으면 fetch + merge FETCH_HEAD 뒤 다시 Push,
//        충돌이면 merge --abort 후 중단. 네트워크 오류는 2·4·8·16초 간격 4회 재시도. 끝나면 원격 SHA = HEAD 확인.
//   mju-run steps <계획.json> [--dry-run]
//        계획의 각 단계(argv, foreach, expect_exit, retry, fallback, require_exists, verify_exists)를 실행 직전에 다시 판정하고
//        허용(allow)일 때만 실행. 출력의 비밀값 형태는 가린다. 실패한 단계의 종료 코드로 끝난다.
//   mju-run doctor [--offline] [--json]          정책 불일치·설치 상태 진단(읽기 전용). 0 정상, 10 설치본 뒤처짐, 11 정책 파일 직접 수정 의심
//   mju-run audit [--since 24h|7d] [--json] [--verify]   감사 기록 요약: 사람에게 간 확인 창을 원인별로 묶고 반복 원인 표시
//   mju-run migration-new <이름> -F <SQL 파일> [--replace <폴더>]   새 마이그레이션 폴더·파일만 만든다(기존 수정 불가, DB 적용 안 함)
//   mju-run ci-rerun <실행 번호>   이 저장소 ci.yml의 claude/* 실패 실행만, 시도 3회 미만일 때 실패한 잡 재실행(배포·병합 워크플로 거부)
//   mju-run record <verify|security|decision> --pr <n> [--sha <40>] [--session <id>] [--details-file <파일>] <필드…>
//        위임 체계 기록(DECISION-AUTHORITY.md 6장)을 PR 댓글 하나로 게시한다. 현재 head SHA를 읽어 맞추고(--sha가 다르면 거부),
//        세션은 이 세션 환경(CLAUDE_CODE_REMOTE_SESSION_ID)에서 정하며, 구현 세션(커밋 Claude-Session)이면 자기 검증으로 거부한다.
//        기록 줄과 상세 파일에 비밀값·개인정보 패턴이 있으면 게시하지 않는다. 필드:
//          verify   --risk low|medium|high --result pass|fail --blockers <n> --scope "<요약>"
//          security --result pass|fail --blockers <n> --owner none|<등급,…> --scope "<요약>"
//          decision --decision merge|hold|owner --owner none|<등급,…> --model <모델> --basis "<근거>"
//   mju-run pr-create --title "<제목>" --body-file <파일> [--draft]
//        현재 claude/* 브랜치가 원격과 같을 때 vercel 대상 PR 하나를 만들고 소유자를 지정한다(리뷰 요청은 가능하면). 본문 검사.
//   mju-run prod-status <이름> [--approval-reference <참조>]
//        소유자 PC 전용 읽기 전용 Production 상태 조회(목록: 가드의 PROD_STATUS). 실행기·스크립트와 저장소 안 import 전부가 원격
//        production·vercel 브랜치의 같은 파일과 같을 때만 운영 자격 증명 실행기를 정해진 인자로 실행한다(다르면 종료 3).
// 종료 코드: 실행한 명령의 종료 코드를 그대로 보존한다. 하네스 자체 오류: 2(사용법), 3(전제 조건), 4(비밀값 검사), 5(병합 충돌),
// 6(판정 거부), 7(사후 검증 실패).
import { spawnSync } from "node:child_process";
import { readFileSync, existsSync, statSync, lstatSync, realpathSync, readdirSync as readdirSyncFs, mkdirSync, mkdtempSync, openSync, fstatSync, ftruncateSync, writeSync, writeFileSync, closeSync, rmSync, constants as fsConst } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve, relative, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const guard = await import(pathToFileURL(join(here, "permission-guard.mjs")).href);
const { decideFull, decidePowerShell, checkPlan, isSecretPath, isBroadAdd, isBroadPathspec, workRoots } = guard;

const out = (s) => process.stdout.write(`${s}\n`);
const err = (s) => process.stderr.write(`${s}\n`);
const die = (code, msg) => { err(`mju-run: ${msg}`); process.exit(code); };

// ── 비밀값·개인정보 패턴(값은 출력하지 않는다) ───────────────────────────────────────────────────────────────
export const SECRET_PATTERNS = [
  ["GitHub 토큰", /\b(gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{40,})\b/],
  ["Anthropic·OpenAI 키", /\bsk-(ant-)?[A-Za-z0-9_-]{20,}\b/],
  ["Stripe·일반 비밀 키", /\b(sk|rk)_(live|test)_[A-Za-z0-9]{16,}\b/],
  ["Supabase 비밀 키", /\bsb_secret_[A-Za-z0-9_-]{16,}\b/],
  ["AWS 액세스 키", /\b(AKIA|ASIA)[0-9A-Z]{16}\b/],
  ["Google API 키", /\bAIza[0-9A-Za-z_-]{35}\b/],
  ["Slack 토큰", /\bxox[abposr]-[A-Za-z0-9-]{10,}\b/],
  ["개인 키", /-----BEGIN (RSA |EC |OPENSSH |DSA |PGP )?PRIVATE KEY-----/],
  ["JWT", /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/],
  ["DB 접속 URL(비밀번호 포함)", /\b(postgres(ql)?|mysql|mongodb(\+srv)?|redis):\/\/[^\s:/@]+:[^\s@]{3,}@/i],
  ["비밀값 대입", /\b[A-Z0-9_]*(SECRET|TOKEN|PASSWORD|PASSWD|API_KEY|PRIVATE_KEY|SERVICE_ROLE_KEY|DATABASE_URL|JWK)[A-Z0-9_]*\s*[:=]\s*["']?(?!\$\{|process\.env|<|your-|example|changeme|xxx|\*\*\*)[A-Za-z0-9+/_=.:@-]{20,}/],
  ["DPAPI 보호 데이터", /\b01000000d08c9ddf0115d1118c7a00c04fc297eb[0-9a-f]{20,}/i],
];
export const PII_PATTERNS = [
  ["휴대전화 번호", /\b01[016789][- .]?\d{3,4}[- .]?\d{4}\b/],
  ["이메일 주소", /\b[A-Za-z0-9._%+-]+@(?!example\.(com|org|net)\b|[A-Za-z0-9.-]*\.invalid\b|[A-Za-z0-9.-]*\.test\b|users\.noreply\.github\.com\b|noreply\.|anthropic\.com\b|localhost\b)[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/],
];
export function redact(text) {
  let t = String(text);
  for (const [, re] of SECRET_PATTERNS) t = t.replace(new RegExp(re.source, re.flags.includes("g") ? re.flags : `${re.flags}g`), "<REDACTED>");
  return t;
}
// 소유자 허용(2026-12-15, A안 + 외부 처리업체 공개 주소 2개 승인): 정책 보존본(Git 원문을 고정 HTML로 저장한 파일)은 처리방침 원문에
// 이미 공개된 주소 3개(운영팀 문의, 처리업체 Supabase·Vercel 개인정보 문의)를 그대로 담는다. 이메일 검사에서만, 지정한 파일 경로와
// 그 파일에 지정한 주소가 둘 다 정확히 같을 때 그 주소 글자만 뺀 뒤 검사한다(다른 이메일·전화번호·비밀값은 그대로 걸린다). 보존본과
// 원문의 일치는 src/lib/policy/operatorNoticeRevision.test.tsx가 검증한다. 소스에 주소가 직접 남지 않게 조립한다.
export const ARCHIVE_EMAIL_EXEMPT = new Map([
  ["src/lib/policy/archives/c8fc5cb.json", [["mjusmartlostfound", "gmail.com"], ["privacy", "supabase.io"], ["privacy", "vercel.com"]].map((p) => p.join("@"))],
]);
// 앞뒤에 주소 글자가 더 붙은 다른 주소(x더하기·gmail.com.evil)는 빼지 않는다.
const archiveEmailRe = (email) => new RegExp(`(?<![A-Za-z0-9._%+-])${email.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![A-Za-z0-9-]|\\.[A-Za-z0-9])`, "g");
const ARCHIVE_EMAIL_RES = new Map([...ARCHIVE_EMAIL_EXEMPT].map(([f, list]) => [f, list.map(archiveEmailRe)]));
// git diff --cached -U0 출력에서 추가된 줄을 검사한다. 반환 [{ file, line, kind }]
export function scanAddedLines(diff) {
  const hits = [];
  let file = null, line = 0, inHunk = false;
  for (const l of String(diff).split("\n")) {
    // 파일 머리(`+++ b/파일`)는 hunk 밖에서만 머리다. hunk 안의 `+++ …`는 `++ …`를 추가한 본문 줄이므로 검사한다.
    if (l.startsWith("diff --git ")) { inHunk = false; continue; }
    if (!inHunk && l.startsWith("+++ ")) { file = l.slice(4).replace(/^b\//, ""); continue; }
    const h = /^@@ -\d+(?:,\d+)? \+(\d+)/.exec(l);
    if (h) { line = Number(h[1]); inHunk = true; continue; }
    if (inHunk && l.startsWith("+")) {
      const exemptRes = ARCHIVE_EMAIL_RES.get(file);
      for (const [kind, re] of [...SECRET_PATTERNS, ...PII_PATTERNS]) {
        const target = exemptRes && kind === "이메일 주소" ? exemptRes.reduce((s, r) => s.replace(r, ""), l.slice(1)) : l;
        if (re.test(target)) hits.push({ file, line, kind });
      }
      line++;
    }
  }
  return hits;
}

// ── 실행 도우미 ──────────────────────────────────────────────────────────────────────────────────────────
const isWin = process.platform === "win32";
const CMD_SHIMS = new Set(["npm", "npx", "vercel"]);
function run(argv, { cwd, capture = true } = {}) {
  let file = argv[0], args = argv.slice(1);
  // Windows의 npm·npx·vercel은 .cmd 묶음이라 cmd.exe로만 실행된다. 계획 판정(checkPlan)이 인자에 cmd 메타 글자가 없음을 확인했고,
  // 여기서도 한 번 더 막는다(cmd가 다시 해석하는 | & < > ^ % ! 등).
  if (isWin && CMD_SHIMS.has(file)) {
    if (args.some((x) => !/^[A-Za-z0-9._\/:=@,+\\~-]+$/.test(x))) return { code: 126, out: "", err: `${file} 인자에 cmd.exe가 해석하는 글자가 있어 실행하지 않는다` };
    args = ["/d", "/s", "/c", file, ...args]; file = process.env.ComSpec || "cmd.exe";
  }
  const r = spawnSync(file, args, { cwd, encoding: "utf8", stdio: capture ? ["ignore", "pipe", "pipe"] : "inherit", maxBuffer: 64 * 1024 * 1024, windowsHide: true });
  return { code: r.error ? 127 : r.status ?? 128, out: r.stdout ?? "", err: r.error ? String(r.error.message) : r.stderr ?? "" };
}
const git = (args, cwd) => run(["git", ...args], { cwd });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const quoteCmd = (argv) => argv.map((x) => `'${String(x).replace(/'/g, "'\\''")}'`).join(" ");
function show(text, max = 200) {
  const lines = redact(text).replace(/\s+$/, "").split("\n");
  if (!lines[0]) return;
  if (lines.length > max) out(`… (${lines.length - max}줄 생략)`);
  out(lines.slice(-max).join("\n"));
}
function repoTop(cwd) {
  const r = git(["rev-parse", "--show-toplevel"], cwd);
  if (r.code !== 0) die(3, "Git 저장소 안에서 실행해야 한다");
  return r.out.trim();
}
function currentClaudeBranch(cwd) {
  const b = git(["rev-parse", "--abbrev-ref", "HEAD"], cwd).out.trim();
  if (!/^claude\/[A-Za-z0-9._\/-]+$/.test(b) || b.includes("..")) die(3, `작업 브랜치(claude/*)에서만 커밋·Push한다(현재: ${b || "알 수 없음"})`);
  return b;
}

// ── check ────────────────────────────────────────────────────────────────────────────────────────────────
function cmdCheck(args) {
  let ps = false;
  if (args[0] === "--ps") { ps = true; args = args.slice(1); }
  if (args[0] !== "--" || args.length < 2) die(2, "사용법: mju-run check [--ps] -- <명령>");
  const command = args.length === 2 ? args[1] : args.slice(1).join(" ");
  const d = ps ? decidePowerShell(command, { cwd: process.cwd() }) : decideFull(command, { cwd: process.cwd() });
  const cls = d.rewritten ? "REWRITE" : d.decision ? d.decision.toUpperCase() : "NONE";
  out(JSON.stringify({ class: cls, reason: d.reason || "허용 목록 밖(사람 확인 또는 auto 분류기)", rewritten: d.rewritten ?? null }, null, 1));
}

// ── commit ───────────────────────────────────────────────────────────────────────────────────────────────
function cmdCommit(args) {
  const dd = args.indexOf("--");
  if (dd !== 2 || !["-F", "-m"].includes(args[0]) || args.length < 4) die(2, "사용법: mju-run commit (-F <파일> | -m <메시지>) -- <파일…>");
  const [flag, msg] = args;
  const files = args.slice(3);
  const cwd = process.cwd();
  const top = repoTop(cwd);
  currentClaudeBranch(cwd);
  if (flag === "-F") {
    // 메시지 파일도 읽기 대상이다(2026-12-12 독립 검증): 비밀 파일·작업 루트 밖 파일은 메시지로 쓰지 않는다. 링크는 실제 대상으로 본다.
    const mf = resolve(cwd, msg);
    if (!existsSync(mf)) die(3, `메시지 파일이 없다: ${msg}`);
    const real = realpathSync(mf);
    if (isSecretPath(mf) || isSecretPath(real)) die(4, `비밀 파일은 커밋 메시지로 쓰지 않는다: ${msg}`);
    const roots = workRoots();
    if (!roots.some((r) => real === r || real.startsWith(r.endsWith(sep) ? r : r + sep))) die(3, `작업 루트 밖 메시지 파일: ${msg}`);
    if (!statSync(real).isFile() || statSync(real).size > 64 * 1024) die(3, `메시지 파일은 64KB 이하 일반 파일이어야 한다: ${msg}`);
  }
  const msgText = flag === "-F" ? readFileSync(resolve(cwd, msg), "utf8") : msg;
  const msgHits = scanAddedLines(`+++ b/COMMIT_MSG\n@@ -0,0 +1 @@\n${msgText.split("\n").map((l) => `+${l}`).join("\n")}\n`);
  if (msgHits.length) { err("mju-run: 커밋 메시지에 비밀값·개인정보로 보이는 줄이 있다(값은 출력하지 않음):"); for (const h of msgHits.slice(0, 10)) err(`  메시지 ${h.line}행 ${h.kind}`); process.exit(4); }
  const rel = [];
  for (const f of files) {
    if (f.startsWith("-") || isBroadAdd(f) || isBroadPathspec(f, cwd, true)) die(3, `파일 경로만 적는다(광범위 staging 금지): ${f}`);
    const abs = resolve(cwd, f);
    if (isSecretPath(abs) || (existsSync(abs) && isSecretPath(realpathSync(abs)))) die(4, `비밀 파일은 커밋하지 않는다: ${f}`);
    const r = relative(top, abs).split(sep).join("/");
    if (r.startsWith("..") || r === "") die(3, `저장소 밖 경로: ${f}`);
    if (existsSync(abs) && statSync(abs).isDirectory()) die(3, `폴더가 아니라 파일 경로를 적는다: ${f}`);
    rel.push(r);
  }
  const before = git(["diff", "--cached", "--name-only"], top).out.split("\n").filter(Boolean);
  const extra = before.filter((x) => !rel.includes(x));
  if (extra.length) die(3, `이미 staging된 다른 파일이 있다(먼저 정리): ${extra.join(", ")}`);
  // --literal-pathspecs: `[id]` 같은 이름도 글롭이 아니라 그대로의 경로로만 staging한다.
  const add = git(["--literal-pathspecs", "add", "--", ...rel], top);
  if (add.code !== 0) { show(add.err); process.exit(add.code); }
  const staged = git(["diff", "--cached", "--name-only"], top).out.split("\n").filter(Boolean);
  const unexpected = staged.filter((x) => !rel.includes(x));
  if (unexpected.length) { git(["--literal-pathspecs", "restore", "--staged", "--", ...staged], top); die(3, `목록 밖 파일이 staging됐다: ${unexpected.join(", ")}`); }
  if (!staged.length) die(3, "staging된 변경이 없다");
  const hits = scanAddedLines(git(["diff", "--cached", "-U0", "--no-color", "--no-ext-diff"], top).out);
  if (hits.length) {
    git(["--literal-pathspecs", "restore", "--staged", "--", ...staged], top);
    err("mju-run: 비밀값·개인정보로 보이는 줄이 있어 staging을 되돌렸다(값은 출력하지 않음):");
    for (const h of hits.slice(0, 30)) err(`  ${h.file}:${h.line} ${h.kind}`);
    process.exit(4);
  }
  out(`staged ${staged.length}개: ${staged.join(", ")}`);
  const c = git(["commit", "-q", flag, msg], cwd);
  if (c.code !== 0) { show(c.out); show(c.err); process.exit(c.code); }
  out(`commit ${git(["rev-parse", "HEAD"], top).out.trim()}`);
}

// ── push ─────────────────────────────────────────────────────────────────────────────────────────────────
const NETWORK_ERR = /Could not resolve host|Connection (reset|refused|timed out)|Operation timed out|RPC failed|early EOF|unexpected disconnect|HTTP 5\d\d|The requested URL returned error: 5\d\d|TLS|SSL_ERROR|gnutls_handshake|Failed to connect/i;
const BEHIND = /\[rejected\].*\((fetch first|non-fast-forward)\)|Updates were rejected because the (remote contains work|tip of your current branch is behind)/i;
async function pushOnce(b, cwd) {
  for (let k = 0; ; k++) {
    const r = git(["push", "-u", "origin", b], cwd);
    if (r.code === 0 || !NETWORK_ERR.test(r.err) || k >= 4) return r;
    err(`mju-run: 네트워크 오류, ${2 ** (k + 1)}초 뒤 재시도(${k + 1}/4)`);
    await sleep(2000 * 2 ** k);
  }
}
async function cmdPush(args) {
  const cwd = process.cwd();
  const b = currentClaudeBranch(cwd);
  if (args.length && !(args.length === 2 && args[0] === "--branch" && args[1] === b)) die(2, `사용법: mju-run push [--branch ${b}](현재 브랜치만 Push한다)`);
  let r = await pushOnce(b, cwd);
  if (r.code !== 0 && BEHIND.test(r.err)) {
    out("원격이 앞서 있다: fetch + merge FETCH_HEAD 후 다시 Push한다(강제 Push 안 함)");
    const f = git(["fetch", "origin", b], cwd);
    if (f.code !== 0) { show(f.err); process.exit(f.code); }
    const m = git(["merge", "--no-edit", "FETCH_HEAD"], cwd);
    if (m.code !== 0) { git(["merge", "--abort"], cwd); show(m.out); die(5, "병합 충돌: merge --abort로 되돌렸다. 충돌을 직접 해결한 뒤 다시 실행한다"); }
    r = await pushOnce(b, cwd);
  }
  show(r.err);
  if (r.code !== 0) process.exit(r.code);
  const head = git(["rev-parse", "HEAD"], cwd).out.trim();
  const remote = git(["ls-remote", "origin", `refs/heads/${b}`], cwd).out.split(/\s+/)[0];
  if (remote !== head) die(7, `Push 뒤 원격 SHA(${remote || "없음"})가 HEAD(${head})와 다르다`);
  out(`push ok ${b} ${head}`);
}

// ── steps ────────────────────────────────────────────────────────────────────────────────────────────────
async function cmdSteps(args) {
  const dry = args.includes("--dry-run");
  const rest = args.filter((x) => x !== "--dry-run");
  if (rest.length !== 1) die(2, "사용법: mju-run steps <계획.json> [--dry-run]");
  const cwd = process.cwd();
  let plan;
  try { plan = JSON.parse(readFileSync(resolve(cwd, rest[0]), "utf8")); } catch (e) { die(2, `계획 파일을 읽을 수 없다: ${e.message}`); }
  const chk = checkPlan(plan, cwd);
  if (!chk.ok) die(6, `계획 거부: ${chk.why}`);
  if (dry) { for (const [k, s] of chk.steps.entries()) out(`[${k + 1}/${chk.steps.length}] ${s.name}: ${s.cmd}${s.cwd !== resolve(cwd) ? ` (cwd ${s.cwd})` : ""}`); return; }
  let last = 0;
  for (const [k, s] of chk.steps.entries()) {
    const tag = `[${k + 1}/${chk.steps.length}] ${s.name}`;
    if (s.require_exists && !existsSync(resolve(s.cwd, s.require_exists))) { err(`${tag}: 전제 조건 실패(없음: ${s.require_exists})`); process.exit(3); }
    const attempt = async (argv) => {
      // 실행 직전 다시 판정(계획 검사 뒤 파일·브랜치가 바뀌었을 수 있다)
      const d = decideFull(quoteCmd(argv), { cwd: s.cwd });
      if (d.decision !== "allow" || d.rewritten) return { code: -1, why: `${d.decision ?? "허용 목록 밖"} ${d.reason ?? ""}` };
      return run(argv, { cwd: s.cwd });
    };
    const t0 = Date.now();
    let r = await attempt(s.argv);
    for (let n = 0; r.code !== -1 && !s.expect_exit.includes(r.code) && n < (s.retry.times ?? 0); n++) {
      err(`${tag}: 종료 ${r.code}, 재시도 ${n + 1}/${s.retry.times}`);
      await sleep(s.retry.delay_ms ?? 2000);
      r = await attempt(s.argv);
    }
    if (r.code !== -1 && !s.expect_exit.includes(r.code) && s.fallback) {
      err(`${tag}: 종료 ${r.code}, 대체 명령 실행: ${quoteCmd(s.fallback)}`);
      r = await attempt(s.fallback);
    }
    if (r.code === -1) { err(`${tag}: 실행 직전 판정 거부: ${r.why}`); process.exit(6); }
    out(`${tag}: 종료 ${r.code} (${Date.now() - t0}ms)`);
    show(r.out); show(r.err, 60);
    if (!s.expect_exit.includes(r.code)) { last = r.code || 1; if (!s.continue_on_error) process.exit(last); continue; }
    if (s.verify_exists && !existsSync(resolve(s.cwd, s.verify_exists))) { err(`${tag}: 사후 검증 실패(없음: ${s.verify_exists})`); process.exit(7); }
  }
  process.exit(last);
}

// ── doctor: 정책 불일치·설치 상태 자동 진단(2026-12-16, 읽기 전용) ─────────────────────────────────────────────
// 설치본(클라우드 /opt/mju, Windows 관리 폴더) · 작업 폴더 정책 파일 · 원격 vercel 끝을 비교해 원인과 할 일을 한 줄로 낸다.
// 아무것도 바꾸지 않는다. 종료: 0 정상, 10 설치본이 뒤처짐(소유자 설치 1회로 해결), 11 작업 폴더 정책 파일이 병합본과도 다름(직접 수정 의심).
const REMOTE = "https://github.com/oyueo-mm/mju-lost-found.git";
const POLICY_FILES = [".claude/settings.json", "scripts/cloud/managed/permission-guard.mjs"];
const sha256hex = async (buf) => (await import("node:crypto")).createHash("sha256").update(buf).digest("hex");
const lfText = (buf) => Buffer.from(buf.toString("binary").replace(/\r\n/g, "\n"), "binary");
function installedInfo() {
  if (isWin) {
    const base = join(process.env.ProgramFiles || "C:\\Program Files", "ClaudeCode", "mju");
    const read = (f) => { try { return JSON.parse(readFileSync(join(base, f), "utf8")); } catch { return null; } };
    const inst = read("installed.json"), trusted = read("trusted.json");
    return { kind: "windows", dir: base, present: !!inst, commit: inst?.commit ?? trusted?.commit ?? null, trusted: trusted?.files ?? null };
  }
  const guardFile = "/opt/mju/permission-guard.mjs";
  return { kind: "cloud", dir: "/opt/mju", present: existsSync(guardFile), commit: null, trusted: null };
}
async function cmdDoctor(args) {
  if (!args.every((x) => ["--offline", "--json"].includes(x))) die(2, "사용법: mju-run doctor [--offline] [--json]");
  const cwd = process.cwd();
  const top = git(["rev-parse", "--show-toplevel"], cwd).out.trim() || null;
  const inst = installedInfo();
  const r = { platform: process.platform, installed: { kind: inst.kind, present: inst.present, commit: inst.commit }, repo: top, branch: null, head: null, remoteTip: null, files: [], causes: [], actions: [] };
  if (top) { r.branch = git(["rev-parse", "--abbrev-ref", "HEAD"], top).out.trim(); r.head = git(["rev-parse", "HEAD"], top).out.trim(); }
  if (!args.includes("--offline")) {
    const ls = git(["ls-remote", REMOTE, "refs/heads/vercel"], top || cwd);
    r.remoteTip = ls.code === 0 ? ls.out.split(/\s+/)[0] || null : null;
    if (!r.remoteTip) r.causes.push("원격 vercel 끝을 읽지 못함(네트워크) — 나머지는 로컬 기준");
  }
  let drift = 0, tampered = 0;
  if (top) for (const rel of POLICY_FILES) {
    const p = join(top, ...rel.split("/"));
    const f = { file: rel, worktree: null, installed: inst.trusted?.[rel] ?? null, originVercel: null };
    try { f.worktree = await sha256hex(lfText(readFileSync(p))); } catch { /* 없음 */ }
    const show = run(["git", "show", `origin/vercel:${rel}`], { cwd: top });
    if (show.code === 0) f.originVercel = await sha256hex(lfText(Buffer.from(show.out, "utf8")));
    if (inst.trusted && f.worktree && f.installed && f.worktree !== f.installed) {
      drift++;
      if (f.originVercel && f.worktree !== f.originVercel) tampered++;
    }
    r.files.push(f);
  }
  if (inst.kind === "windows") {
    if (!inst.present) { r.causes.push("PC에 관리 정책이 설치되지 않음"); r.actions.push("소유자: 저장소 폴더에서 install-managed.ps1 -Apply (UAC 1회)"); }
    if (drift && !tampered) { r.causes.push(`작업 폴더 정책 파일 ${drift}개가 설치본(${String(inst.commit).slice(0, 12)})보다 새 병합본: PC 설치본이 뒤처짐`); r.actions.push("소유자: git pull --ff-only origin vercel 뒤 install-managed.ps1 -Apply (UAC 1회). 그동안 읽기·검색·허용 목록 명령은 확인 없이 진행된다"); }
    if (tampered) r.causes.push(`작업 폴더 정책 파일 ${tampered}개가 설치본·origin/vercel 모두와 다름: 직접 수정 또는 다른 브랜치 — 엄격 모드 유지`);
    const inst2 = top ? join(top, "scripts", "cloud", "windows", "install-managed.ps1") : null;
    if (inst2 && existsSync(inst2)) { const b = readFileSync(inst2).subarray(0, 3); if (!(b[0] === 0xef && b[1] === 0xbb && b[2] === 0xbf)) r.causes.push("작업 폴더 설치기에 UTF-8 BOM이 없음: Windows PowerShell 5.1이 CP949로 읽어 구문 오류(PR #84 수정). pwsh 7로 실행하거나 #84 병합 뒤 실행"); }
  } else {
    const st = run([process.execPath, join(top || cwd, "scripts", "cloud", "bootstrap.mjs"), "status"], { cwd: top || cwd });
    if (st.code === 10) { r.causes.push("클라우드 설치 정책이 원격 vercel보다 뒤처짐(Setup script 고정 커밋)"); r.actions.push("소유자: claude.ai 환경 Setup script를 `node scripts/cloud/bootstrap.mjs loader` 출력으로 갱신(환경 변경 승인 1회), 새 스레드부터 적용"); }
    else if (st.code !== 0) r.causes.push(`bootstrap status 종료 ${st.code}`);
  }
  if (r.remoteTip && inst.commit && r.remoteTip !== inst.commit) r.causes.push(`원격 vercel 끝 ${r.remoteTip.slice(0, 12)} ≠ 설치 커밋 ${String(inst.commit).slice(0, 12)}(정책 파일이 바뀌었는지는 위 파일 비교로 판단)`);
  if (!r.causes.length) r.causes.push("이상 없음");
  const code = tampered ? 11 : drift || r.causes.some((x) => /뒤처짐/.test(x)) ? 10 : 0;
  if (args.includes("--json")) out(JSON.stringify({ ...r, exit: code }, null, 1));
  else { out(`설치본: ${inst.kind} ${inst.present ? "있음" : "없음"} ${inst.commit ? String(inst.commit).slice(0, 12) : ""}`); out(`작업 폴더: ${top ?? "-"} ${r.branch ?? ""} ${r.head?.slice(0, 12) ?? ""}  원격 vercel: ${r.remoteTip?.slice(0, 12) ?? "-"}`); for (const c of r.causes) out(`원인: ${c}`); for (const a of r.actions) out(`할 일: ${a}`); }
  process.exit(code);
}

// ── audit: 감사 기록 요약(2026-12-16, 읽기 전용) ───────────────────────────────────────────────────────────────
// 사람에게 간 확인 창(PermissionRequest)을 바로 앞의 가드 판정(PreToolUse)과 이어 원인별로 묶는다. 같은 원인이 반복되면
// "반복"으로 표시한다 — 그 원인을 허용 목록·대체 방법으로 고치는 것이 다음 정책 PR의 대상이다. --verify는 해시 연결을 확인한다.
function causeOf(pre) {
  if (!pre) return "가드 기록 없음(가드 대상 밖 도구 또는 다른 훅)";
  if (pre.decision === "ask") return `가드 확인: ${String(pre.reason).split("\n")[0].replace(/^\[승인 필요\]\s*/, "")}`;
  if (pre.decision === "none") {
    const heads = String(pre.input).split(/\s*(?:&&|\|\||;|\|)\s*/).map((s) => s.trim().split(/\s+/)[0]).filter(Boolean);
    return `가드 무판정(규칙·분류기): ${[...new Set(heads)].slice(0, 4).join(" ") || pre.tool}`;
  }
  if (pre.decision === "allow" || pre.decision === "rewrite") return "가드 허용 뒤 CLI 자체 검사(작업 폴더 밖 경로·관리 규칙 등)";
  return `가드 ${pre.decision}`;
}
function cmdAudit(args) {
  let since = 24 * 3600e3, json = false, verify = false, dir = guard.auditDir({ read: true });
  for (let k = 0; k < args.length; k++) {
    const a = args[k];
    if (a === "--json") json = true;
    else if (a === "--verify") verify = true;
    else if (a === "--since") { const m = /^(\d+)([hd])$/.exec(args[++k] ?? ""); if (!m) die(2, "--since <N>h|<N>d"); since = Number(m[1]) * (m[2] === "h" ? 3600e3 : 86400e3); }
    else if (a === "--dir") { dir = resolve(args[++k] ?? ""); }
    else die(2, "사용법: mju-run audit [--since 24h|7d] [--json] [--verify] [--dir <폴더>]");
  }
  if (!existsSync(dir)) { out(`감사 기록 없음: ${dir}`); return; }
  const cutoff = Date.now() - since;
  const files = guard.listAuditFiles(dir).filter((f) => { const d = Date.parse(f.slice(-16, -6)); return Number.isNaN(d) || d + 86400e3 >= cutoff; });
  const recs = [];
  const broken = [];
  for (const f of files) {
    const lines = readFileSync(join(dir, f), "utf8").split("\n").filter(Boolean);
    if (verify) for (const b of guard.verifyAuditLines(lines)) broken.push({ file: f, ...b });
    for (const l of lines) { try { const r = JSON.parse(l); if (Date.parse(r.t) >= cutoff) recs.push(r); } catch { /* 검증에서 보고 */ } }
  }
  const byEv = {}, byDecision = {}, prompts = new Map(), denied = new Map();
  const lastPre = new Map();
  for (const r of recs) {
    byEv[r.ev] = (byEv[r.ev] ?? 0) + 1;
    if (r.ev === "PreToolUse") { byDecision[r.decision] = (byDecision[r.decision] ?? 0) + 1; lastPre.set(`${r.sid}\u0000${r.tool}\u0000${r.input}`, r); }
    if (r.ev === "PermissionRequest") {
      const cause = causeOf(lastPre.get(`${r.sid}\u0000${r.tool}\u0000${r.input}`));
      const e = prompts.get(cause) ?? { count: 0, examples: [] };
      e.count++; if (e.examples.length < 3) e.examples.push(r.input); prompts.set(cause, e);
    }
    if (r.ev === "PermissionDenied") { const k = String(r.reason).split("\n")[0].slice(0, 120) || "(사유 없음)"; denied.set(k, (denied.get(k) ?? 0) + 1); }
  }
  const promptList = [...prompts].sort((a, b) => b[1].count - a[1].count).map(([cause, e]) => ({ cause, count: e.count, repeated: e.count >= 2, examples: e.examples }));
  const report = { dir, since_hours: Math.round(since / 3600e3), events: byEv, guard_decisions: byDecision, prompts: promptList, classifier_denied: [...denied].map(([reason, count]) => ({ reason, count })), integrity: verify ? (broken.length ? broken.slice(0, 20) : "ok") : "미확인(--verify)" };
  if (json) { out(JSON.stringify(report, null, 1)); return; }
  out(`감사 기록 ${dir} (최근 ${report.since_hours}시간)`);
  out(`이벤트: ${JSON.stringify(byEv)}  가드 판정: ${JSON.stringify(byDecision)}`);
  out(`사람에게 간 확인 창: ${promptList.reduce((s, p) => s + p.count, 0)}건`);
  for (const p of promptList) out(`  ${p.repeated ? "[반복] " : ""}${p.count}건  ${p.cause}${p.examples.length ? `  예: ${p.examples[0].slice(0, 120)}` : ""}`);
  if (byEv.PermissionHold) out(`답이 없어 자동 보류한 확인 창: ${byEv.PermissionHold}건`);
  if (denied.size) { out("auto 분류기 거부:"); for (const d of report.classifier_denied) out(`  ${d.count}건  ${d.reason}`); }
  if (verify) out(`무결성: ${broken.length ? `문제 ${broken.length}건(--json으로 위치)` : "ok"}`);
}

// ── migration-new: 새 마이그레이션 파일 만들기(2026-12-16) ─────────────────────────────────────────────────────
// prisma/migrations 쓰기는 사람 확인 대상이라(기존 마이그레이션 수정 방지) 새 마이그레이션을 만들 때마다 확인 창이 떴다(실측).
// 이 하위 명령은 "아직 없는 새 폴더 하나 + migration.sql"만 만든다. 기존 마이그레이션은 바꾸지 않는다(--replace는 vercel에 없는,
// 이 브랜치에서 만든 마이그레이션만). DB에 적용하지 않는다(적용은 local-test-db·Preview 절차, Production은 승인). 추가형이 아닌 문장이
// 있으면 알린다(병합 단계에서 소유자 병합 대상).
export const NON_ADDITIVE = /\b(DROP\s+(TABLE|COLUMN|INDEX|CONSTRAINT|TYPE|SCHEMA|VIEW|FUNCTION|TRIGGER|POLICY|EXTENSION)|RENAME\s+(TO|COLUMN)|ALTER\s+COLUMN\s+\S+\s+(SET\s+DATA\s+)?TYPE|TRUNCATE|DELETE\s+FROM|UPDATE\s+\S+\s+SET|ALTER\s+TABLE\s+\S+\s+DROP|REVOKE|GRANT)\b/i;
function cmdMigrationNew(args) {
  const usage = "사용법: mju-run migration-new <이름(소문자·숫자·_)> -F <SQL 파일> [--replace <이 브랜치에서 만든 폴더명>]";
  const [name, flag, file, ...rest] = args;
  if (!/^[a-z0-9_]{1,80}$/.test(name ?? "") || flag !== "-F" || !file) die(2, usage);
  let replace = null;
  if (rest.length) { if (rest.length !== 2 || rest[0] !== "--replace" || !guard.MIGRATION_DIR_RE.test(rest[1])) die(2, usage); replace = rest[1]; }
  const cwd = process.cwd();
  const top = repoTop(cwd);
  const src = resolve(cwd, file);
  if (!existsSync(src)) die(3, `SQL 파일이 없다: ${file}`);
  const real = realpathSync(src);
  if (isSecretPath(src) || isSecretPath(real)) die(4, `비밀 파일은 쓰지 않는다: ${file}`);
  if (!workRoots().some((r) => real === r || real.startsWith(r.endsWith(sep) ? r : r + sep))) die(3, `작업 루트 밖 파일: ${file}`);
  if (!statSync(real).isFile() || statSync(real).size > 256 * 1024) die(3, "SQL 파일은 256KB 이하 일반 파일이어야 한다");
  const sql = readFileSync(real, "utf8");
  const hits = scanAddedLines(`+++ b/migration.sql\n@@ -0,0 +1 @@\n${sql.split("\n").map((l) => `+${l}`).join("\n")}\n`);
  if (hits.length) { err("mju-run: SQL에 비밀값·개인정보로 보이는 줄이 있다(값은 출력하지 않음):"); for (const h of hits.slice(0, 10)) err(`  ${h.line}행 ${h.kind}`); process.exit(4); }
  const migDir = join(top, "prisma", "migrations");
  if (!existsSync(migDir) || realpathSync(migDir) !== join(realpathSync(top), "prisma", "migrations")) die(3, "prisma/migrations 폴더가 저장소 안의 실제 폴더가 아니다");
  if (lstatSync(migDir).isSymbolicLink()) die(3, "prisma/migrations가 링크다");
  const existing = (readdirSyncSafe(migDir)).filter((d) => guard.MIGRATION_DIR_RE.test(d)).sort();
  let dirName;
  // 링크·하드 링크를 따라 다른 파일(.claude/settings.json, 관리 정책 등)에 쓰지 않는다(2026-12-16 독립 검증 B2):
  // 폴더는 링크가 아닌 실제 폴더, migration.sql은 링크가 아니고 다른 이름과 공유하지 않는(nlink 1) 일반 파일이어야 하고,
  // 쓰기는 O_NOFOLLOW로 열어 연 뒤에도 다시 확인한다.
  const realMig = realpathSync(migDir);
  const lst = (p) => { try { return lstatSync(p); } catch (e) { if (e?.code === "ENOENT") return null; throw e; } };
  if (replace) {
    if (!existing.includes(replace)) die(3, `없는 마이그레이션: ${replace}`);
    const relSql = `prisma/migrations/${replace}/migration.sql`;
    if (git(["cat-file", "-e", `origin/vercel:${relSql}`], top).code === 0) die(6, `vercel에 이미 병합된 마이그레이션은 바꾸지 않는다(기존 마이그레이션 수정은 소유자 승인): ${replace}`);
    const d = lst(join(migDir, replace));
    if (!d || d.isSymbolicLink() || !d.isDirectory() || realpathSync(join(migDir, replace)) !== join(realMig, replace)) die(6, `마이그레이션 폴더가 실제 폴더가 아니다(링크 등): ${replace}`);
    const others = readdirSyncSafe(join(migDir, replace)).filter((f) => f !== "migration.sql");
    if (others.length) die(3, `폴더에 migration.sql 밖의 파일이 있다: ${others.join(", ")}`);
    const f = lst(join(migDir, replace, "migration.sql"));
    if (f && (f.isSymbolicLink() || !f.isFile() || f.nlink !== 1)) die(6, `migration.sql이 일반 파일이 아니다(링크·하드 링크): ${replace}`);
    dirName = replace;
  } else {
    const newest = existing.length ? existing[existing.length - 1].slice(0, 14) : "0";
    let ts = new Date().toISOString().replace(/[-:T]/g, "").slice(0, 14);
    if (ts <= newest) ts = String(BigInt(newest) + 1n).padStart(14, "0");
    dirName = `${ts}_${name}`;
    if (lst(join(migDir, dirName))) die(3, `이미 있다: ${dirName}`);
    mkdirSync(join(migDir, dirName)); // 하나만, recursive 아님: 그 사이 생긴 이름(링크 포함)이면 EEXIST로 실패
  }
  const target = join(migDir, dirName, "migration.sql");
  if (realpathSync(join(migDir, dirName)) !== join(realMig, dirName)) die(6, `마이그레이션 폴더가 prisma/migrations 밖을 가리킨다: ${dirName}`);
  const NOFOLLOW = fsConst.O_NOFOLLOW ?? 0;
  const fd = openSync(target, fsConst.O_WRONLY | fsConst.O_CREAT | (replace ? 0 : fsConst.O_EXCL) | NOFOLLOW, 0o644); // 자르기는 확인 뒤에
  try {
    const st = fstatSync(fd);
    if (!st.isFile() || st.nlink !== 1) die(6, "migration.sql이 일반 파일이 아니다(하드 링크)");
    if (replace) ftruncateSync(fd, 0);
    writeSync(fd, sql.endsWith("\n") ? sql : `${sql}\n`);
  } finally { closeSync(fd); }
  out(`${replace ? "replaced" : "created"} prisma/migrations/${dirName}/migration.sql`);
  if (NON_ADDITIVE.test(sql)) out("주의: 추가형이 아닌 문장(DROP·RENAME·타입 변경·DELETE·UPDATE·GRANT 등)이 있다. 이 마이그레이션 PR은 소유자 병합 대상이다(AGENTS.md 병합 규칙)");
}
const readdirSyncSafe = (d) => { try { return readdirSyncFs(d); } catch { return []; } };

// ── ci-rerun ─────────────────────────────────────────────────────────────────────────────────────────────
// 2026-12-16(YachtLab 비교·소유자 지시 "CI 실행은 자율"): `gh api … /actions/runs/<id>/rerun-failed-jobs`는 실행 번호만으로는
// 배포 워크플로인지 알 수 없어 가드가 확인 창으로 보낸다. 이 하위 명령은 실행을 먼저 읽어 이 저장소의 ci.yml이 claude/* 브랜치에서
// 실패·취소된 경우만, 시도 3회 이하(제한된 재시도)일 때 실패한 잡만 다시 돌린다. 배포·병합·다른 워크플로는 거부한다.
export const CI_RERUN_MAX_ATTEMPT = 3;
export function ciRerunRefusal(run, repo, branchHead) {
  if (!run || typeof run !== "object") return "실행 정보를 읽지 못했다";
  if (!repo || run.repository?.full_name !== repo) return `이 저장소(${repo || "알 수 없음"})의 실행이 아니다`;
  if (run.head_repository?.full_name && run.head_repository.full_name !== repo) return "포크에서 온 실행은 다시 돌리지 않는다";
  if (run.path !== ".github/workflows/ci.yml") return `CI 워크플로(ci.yml)만 다시 돌린다: ${run.path ?? "경로 없음"}`;
  if (typeof run.head_branch !== "string" || !/^claude\/[A-Za-z0-9._\/-]+$/.test(run.head_branch) || run.head_branch.includes("..")) return `claude/* 브랜치 실행만 다시 돌린다: ${run.head_branch ?? "브랜치 없음"}`;
  if (run.status !== "completed") return `끝난 실행만 다시 돌린다(현재 ${run.status})`;
  if (!["failure", "cancelled", "timed_out"].includes(run.conclusion)) return `실패·취소·시간 초과만 다시 돌린다(현재 ${run.conclusion})`;
  if (!(Number(run.run_attempt) >= 1) || Number(run.run_attempt) >= CI_RERUN_MAX_ATTEMPT) return `재시도 한도(${CI_RERUN_MAX_ATTEMPT}회 시도) 도달: 원인을 고친 뒤 새 커밋으로 돌린다`;
  // #96 독립 재검증 비차단: 옛 커밋의 실행을 다시 돌리면 같은 concurrency group(cancel-in-progress)의 최신 head 실행이 취소될 수 있다.
  if (!/^[0-9a-f]{40}$/.test(String(branchHead ?? "")) || run.head_sha !== branchHead) return `브랜치의 현재 커밋(${String(branchHead ?? "알 수 없음").slice(0, 12)}) 실행만 다시 돌린다(이 실행은 ${String(run.head_sha ?? "").slice(0, 12)})`;
  return null;
}
export function repoFromRemoteUrl(url) {
  const m = /[/:]([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+?)(\.git)?\/?$/.exec(String(url).trim());
  return m ? `${m[1]}/${m[2]}` : null;
}
function cmdCiRerun(args) {
  if (args.length !== 1 || !/^\d{1,15}$/.test(args[0])) die(2, "사용법: mju-run ci-rerun <실행 번호>");
  const cwd = process.cwd();
  const repo = repoFromRemoteUrl(REMOTE);
  const g = run(["gh", "api", `repos/${repo}/actions/runs/${args[0]}`], { cwd });
  if (g.code !== 0) { show(g.err); die(3, "실행 정보를 읽지 못했다"); }
  let info = null; try { info = JSON.parse(g.out); } catch { /* 아래에서 거부 */ }
  let branchHead = null;
  if (info && typeof info.head_branch === "string" && /^claude\/[A-Za-z0-9._\/-]+$/.test(info.head_branch)) {
    const b = run(["gh", "api", `repos/${repo}/branches/${info.head_branch.split("/").map(encodeURIComponent).join("/")}`, "--jq", ".commit.sha"], { cwd });
    if (b.code === 0) branchHead = b.out.trim();
  }
  const why = ciRerunRefusal(info, repo, branchHead);
  if (why) die(6, `다시 돌리지 않는다: ${why}`);
  const p = run(["gh", "api", "-X", "POST", `repos/${repo}/actions/runs/${args[0]}/rerun-failed-jobs`], { cwd });
  if (p.code !== 0) { show(p.err); process.exit(p.code); }
  out(`ci-rerun ok run=${args[0]} branch=${info.head_branch} attempt=${Number(info.run_attempt) + 1}`);
}

// ── record ───────────────────────────────────────────────────────────────────────────────────────────────
// 2026-12-17(위임 체계 첫 실전): 검증 기록 게시를 head 확인 && for 루프로 묶으면 가드가 루프를 펼치지 못해 확인 창이 떴다.
// 기록 게시는 위임 체계의 필수 단계라 하나의 허용 명령으로 만든다. 기록 형식은 scripts/ci/delegation.mjs·verification.mjs 파서와
// 같다(scripts/ci/delegation.test.ts가 이 함수의 출력을 그 파서로 읽어 확인). 이 실행기는 /opt/mju에 홀로 설치되므로 형식을 직접 만든다.
export const RECORD_OWNER = /^(none|(boundary|data|cost|privacy|production)(,(boundary|data|cost|privacy|production))*)$/;
export const RECORD_SESSION = /^session_[A-Za-z0-9]{8,64}$/;
const oneLine = (t) => String(t ?? "").replace(/\s+/g, " ").trim();
/** 순수 함수. 기록 한 줄(잘못된 값이면 오류 메시지 문자열을 던진다). */
export function recordLine(kind, f) {
  const need = (k, re) => { if (!re.test(String(f[k] ?? ""))) throw `--${k} 값이 올바르지 않다: ${f[k] ?? "(없음)"}`; return f[k]; };
  need("sha", /^[0-9a-f]{40}$/); need("session", RECORD_SESSION);
  if (kind === "verify") {
    need("risk", /^(low|medium|high)$/); need("result", /^(pass|fail)$/); need("blockers", /^\d{1,3}$/);
    const scope = oneLine(f.scope); if (!scope) throw "--scope 요약이 필요하다";
    return `MJU-FIND-VERIFY sha=${f.sha} risk=${f.risk} result=${f.result} blockers=${f.blockers} session=${f.session} scope=${scope}`;
  }
  if (kind === "security") {
    need("result", /^(pass|fail)$/); need("blockers", /^\d{1,3}$/); need("owner", RECORD_OWNER);
    const scope = oneLine(f.scope); if (!scope) throw "--scope 요약이 필요하다";
    return `MJU-FIND-SECURITY sha=${f.sha} result=${f.result} blockers=${f.blockers} owner=${f.owner} session=${f.session} scope=${scope}`;
  }
  if (kind === "decision") {
    need("decision", /^(merge|hold|owner)$/); need("owner", RECORD_OWNER); need("model", /^[A-Za-z0-9._\[\]-]{3,64}$/);
    if (f.decision === "owner" && f.owner === "none") throw "decision=owner는 --owner에 등급을 적는다";
    const basis = oneLine(f.basis); if (!basis) throw "--basis 근거가 필요하다";
    return `MJU-FIND-DECISION sha=${f.sha} decision=${f.decision} owner=${f.owner} model=${f.model} session=${f.session} basis=${basis}`;
  }
  throw "종류는 verify | security | decision";
}
/** 순수 함수. 클라우드 세션 환경의 세션 ID(cse_… 또는 session_…)를 기록 형식(session_…)으로. 없으면 null. */
/** @param {Record<string, string | undefined>} [env] */
export function envSession(env = process.env) {
  const v = String(env.CLAUDE_CODE_REMOTE_SESSION_ID ?? "").trim();
  if (!v) return null;
  const s = v.startsWith("session_") ? v : `session_${v.replace(/^cse_/, "")}`;
  return RECORD_SESSION.test(s) ? s : null;
}
export const RECORD_FLAGS = new Set(["--pr", "--sha", "--session", "--details-file", "--risk", "--result", "--blockers", "--owner", "--scope", "--decision", "--model", "--basis"]);
function cmdRecord(args) {
  const [kind, ...rest] = args;
  const f = {};
  for (let k = 0; k < rest.length; k += 2) {
    if (!RECORD_FLAGS.has(rest[k]) || rest[k + 1] === undefined) die(2, `알 수 없는 인자: ${rest[k]} (파일 머리말 참고)`);
    f[rest[k].slice(2)] = rest[k + 1];
  }
  if (!/^\d{1,9}$/.test(f.pr ?? "")) die(2, "사용법: mju-run record <verify|security|decision> --pr <n> …");
  // 세션 격리 안(HARDENING.md)에서는 네트워크가 없다: 인자 형식을 먼저 본 뒤(격리 안팎 같은 종료 코드), 고정 중개자가 바깥에서
  // 이 고정본으로 다시 실행한다(진짜 세션 ID로).
  if (process.env.MJU_SANDBOXED === "1" && !process.env.MJU_BROKER_CHILD) {
    const r = spawnSync(process.execPath, [join(here, "mju-broker.mjs"), "client", "record", ...args], { stdio: "inherit" });
    process.exit(r.status ?? 1);
  }
  const repo = repoFromRemoteUrl(REMOTE);
  const cwd = process.cwd();
  const g = run(["gh", "api", `repos/${repo}/pulls/${f.pr}`], { cwd });
  if (g.code !== 0) { show(g.err); die(3, "PR을 읽지 못했다"); }
  let pr = null; try { pr = JSON.parse(g.out); } catch { /* 아래에서 거부 */ }
  if (!pr || pr.state !== "open" || pr.base?.repo?.full_name !== repo) die(6, "이 저장소의 열린 PR이 아니다");
  if (f.sha && f.sha !== pr.head.sha) die(6, `--sha가 현재 head(${pr.head.sha.slice(0, 7)})와 다르다: 새 head를 다시 검증한다`);
  f.sha = pr.head.sha;
  const mine = envSession();
  if (mine && f.session && f.session !== mine) die(6, `--session이 이 세션(${mine})과 다르다`);
  f.session = f.session ?? mine;
  if (!f.session) die(2, "세션을 알 수 없다: --session session_… 를 적는다(클라우드에서는 자동)");
  const cm = run(["gh", "api", `repos/${repo}/pulls/${f.pr}/commits?per_page=100`], { cwd });
  if (cm.code !== 0) { show(cm.err); die(3, "커밋 목록을 읽지 못했다"); }
  if (cm.out.includes(`claude.ai/code/${f.session}`)) die(6, "이 세션이 구현한 PR이다: 자기 PR은 검증·검토·결정하지 않는다(DECISION-AUTHORITY.md 4장)");
  let line;
  try { line = recordLine(kind, f); } catch (e) { die(2, String(e)); }
  let body = line;
  if (f["details-file"]) body += `\n\n${readFileSync(f["details-file"], "utf8").replace(/^MJU-FIND-[A-Z]+\b.*$/gm, "").trim()}`;
  body += "\n\n---\n_Generated by [Claude Code](https://claude.ai/code)_\n";
  for (const [what, re] of [...SECRET_PATTERNS, ...PII_PATTERNS]) if (re.test(body)) die(4, `기록에 ${what} 형태가 있어 게시하지 않는다(값은 출력하지 않음)`);
  const dir = mkdtempSync(join(tmpdir(), "mju-record-"));
  const file = join(dir, "body.md");
  writeFileSync(file, body, { mode: 0o600 });
  const p = run(["gh", "api", "-X", "POST", `repos/${repo}/issues/${f.pr}/comments`, "-F", `body=@${file}`, "--jq", ".html_url"], { cwd });
  rmSync(dir, { recursive: true, force: true });
  if (p.code !== 0) { show(p.err); process.exit(p.code); }
  out(`record ok ${kind} pr=${f.pr} sha=${f.sha.slice(0, 7)} session=${f.session} ${p.out.trim()}`);
}

// ── pr-create ──────────────────────────────────────────────────────────────────────────────────────────────
// 현재 claude/* 브랜치(원격 SHA = HEAD)에서 vercel 대상 PR 하나. 같은 head의 열린 PR이 있으면 그 PR을 알려 준다.
// 본문은 파일로만 받고 비밀값·개인정보·위임 기록 표식을 검사한다. 소유자 지정과 리뷰 요청은 실패해도 계속(자기 PR 리뷰 요청은 422).
export const PR_BODY_FORBIDDEN = /MJU-FIND-(VERIFY|SECURITY|DECISION|OWNER-APPROVED)\b|MJU-INTEGRITY /;
function cmdPrCreate(args) {
  const f = { draft: false };
  for (let k = 0; k < args.length; k++) {
    if (args[k] === "--draft") { f.draft = true; continue; }
    if (args[k] === "--title" || args[k] === "--body-file") { f[args[k].slice(2)] = args[++k]; continue; }
    die(2, `알 수 없는 인자: ${args[k]} (사용: mju-run pr-create --title "<제목>" --body-file <파일> [--draft])`);
  }
  if (!f.title || !f["body-file"]) die(2, "사용: mju-run pr-create --title \"<제목>\" --body-file <파일> [--draft]");
  const cwd = process.cwd();
  const b = currentClaudeBranch(cwd);
  const body = readFileSync(f["body-file"], "utf8");
  if (PR_BODY_FORBIDDEN.test(body) || PR_BODY_FORBIDDEN.test(f.title)) die(4, "PR 본문에 위임 기록·승인 표식을 넣지 않는다(기록은 mju-run record)");
  for (const [what, re] of [...SECRET_PATTERNS, ...PII_PATTERNS]) if (re.test(body) || re.test(f.title)) die(4, `PR 본문에 ${what} 형태가 있어 만들지 않는다(값은 출력하지 않음)`);
  const head = git(["rev-parse", "HEAD"], cwd).out.trim();
  const remote = git(["ls-remote", "origin", `refs/heads/${b}`], cwd).out.split(/\s+/)[0];
  if (remote !== head) die(3, `원격 ${b}(${remote || "없음"})가 HEAD(${head.slice(0, 7)})와 다르다: 먼저 mju-run push`);
  const repo = repoFromRemoteUrl(REMOTE);
  const owner = repo.split("/")[0];
  const ex = run(["gh", "api", `repos/${repo}/pulls?state=open&head=${owner}:${b}`, "--jq", ".[0].html_url // empty"], { cwd });
  if (ex.code === 0 && ex.out.trim()) { out(`pr exists ${ex.out.trim()}`); return; }
  const c = run(["gh", "api", "-X", "POST", `repos/${repo}/pulls`, "-f", `title=${f.title}`, "-f", `head=${b}`, "-f", "base=vercel", "-F", `body=@${f["body-file"]}`, ...(f.draft ? ["-F", "draft=true"] : []), "--jq", "[.number, .html_url] | @tsv"], { cwd });
  if (c.code !== 0) { show(c.err); process.exit(c.code); }
  const [num, url] = c.out.trim().split("\t");
  const a = run(["gh", "api", "-X", "POST", `repos/${repo}/issues/${num}/assignees`, "-f", `assignees[]=${owner}`], { cwd });
  if (a.code !== 0) err(`mju-run: 담당자 지정 실패(계속): ${a.err.split("\n")[0].slice(0, 120)}`);
  const r = run(["gh", "api", "-X", "POST", `repos/${repo}/pulls/${num}/requested_reviewers`, "-f", `reviewers[]=${owner}`], { cwd });
  if (r.code !== 0) err("mju-run: 리뷰 요청 생략(자기 PR이면 GitHub가 거부한다)");
  out(`pr ok #${num} ${url}`);
}

// ── prod-status ──────────────────────────────────────────────────────────────────────────────────────────
// 검증된 읽기 전용 Production 상태 조회(2026-12-23 출시 오탐). 소유자 PC에서 운영 자격 증명 실행기를 PROD_STATUS의 스크립트·인자
// 하나로만 부른다. 실행 직전에 실행기·스크립트와 그 저장소 안 import(정적·동적·jiti·new URL 파일) 전부의 작업 트리 내용이 원격
// production 또는 vercel 브랜치(ls-remote로 지금 원격 SHA를 읽고 로컬 참조는 믿지 않는다)의 같은 파일과 같은지 확인한다.
// 하나라도 다르거나 확인할 수 없으면 실행하지 않는다(종료 3). node_modules와 Node 자체는 확인 대상이 아니다(PERMISSIONS 13장 한계).
const LOCAL_SPEC = /(?:\bfrom\s*|\bimport\s*\(?\s*|\.import\(\s*|new URL\(\s*)["'](\.{1,2}\/[^"'\s]+)["']/g;
export function localClosure(top, entries) {
  const seen = new Set(), queue = [...entries];
  while (queue.length) {
    const rel = queue.shift().replace(/\\/g, "/");
    if (seen.has(rel)) continue;
    if (rel.startsWith("../") || rel.includes("/../") || rel.startsWith("/")) throw new Error(`저장소 밖 경로: ${rel}`);
    seen.add(rel);
    if (!/\.(m?js|ts)$/.test(rel)) continue;
    const text = readFileSync(join(top, rel), "utf8");
    for (const m of text.matchAll(LOCAL_SPEC)) queue.push(relative(top, resolve(top, dirname(rel), m[1])).split(sep).join("/"));
  }
  return [...seen].sort();
}
const blobIdOf = async (buf) => (await import("node:crypto")).createHash("sha1").update(Buffer.concat([Buffer.from(`blob ${buf.length}\0`), buf])).digest("hex");
async function cmdProdStatus(args) {
  const [name, ...rest] = args;
  const op = Object.hasOwn(guard.PROD_STATUS, name ?? "") ? guard.PROD_STATUS[name] : null;
  if (!op) die(2, `사용법: mju-run prod-status <${Object.keys(guard.PROD_STATUS).join("|")}> [--approval-reference <참조>]`);
  let ref = "READ-ONLY-STATUS";
  if (rest.length) {
    if (rest.length !== 2 || rest[0] !== "--approval-reference") die(2, "인자는 --approval-reference <참조> 하나만");
    ref = rest[1];
  }
  const launch = ["--confirm-production", "--approval-reference", ref, "--", op.script, ...op.args];
  if (!guard.prodStatusOf(launch)) die(2, "승인 참조 형식이 맞지 않는다(STANDING 금지)");
  const top = repoTop(process.cwd());
  let files;
  try { files = localClosure(top, [guard.PROD_LAUNCHER, op.script]); } catch (e) { die(3, `확인할 파일 목록을 만들 수 없다: ${e.message}`); }
  const heads = {};
  for (const b of ["production", "vercel"]) {
    const r = git(["ls-remote", "origin", `refs/heads/${b}`], top);
    const sha = r.code === 0 ? r.out.split(/\s+/)[0] : "";
    if (/^[0-9a-f]{40}$/.test(sha) && git(["cat-file", "-e", `${sha}^{commit}`], top).code === 0) heads[b] = sha;
  }
  if (!Object.keys(heads).length) die(3, "원격 production·vercel 브랜치를 확인할 수 없다(네트워크 또는 git fetch origin production vercel 필요)");
  const bad = [];
  for (const f of files) {
    let id;
    try { id = await blobIdOf(lfText(readFileSync(join(top, f)))); } catch { bad.push(`${f}(읽기 실패)`); continue; }
    const ok = Object.values(heads).some((sha) => {
      const r = git(["rev-parse", "--verify", "--quiet", `${sha}:${f}`], top);
      return r.code === 0 && r.out.trim() === id;
    });
    if (!ok) bad.push(f);
  }
  if (bad.length) die(3, `검토된 커밋(${Object.entries(heads).map(([b, s]) => `${b}@${s.slice(0, 7)}`).join(", ")})과 다른 파일이 있어 실행하지 않는다: ${bad.join(", ")}`);
  out(`prod-status: ${name} 확인 ${files.length}개 파일 = ${Object.entries(heads).map(([b, s]) => `${b}@${s.slice(0, 7)}`).join("|")}`);
  // Node 실행 옵션으로 다른 코드를 끼워 넣지 못하게 한다.
  const env = { ...process.env };
  for (const k of Object.keys(env)) if (/^NODE_(OPTIONS|PATH|REPL_EXTERNAL_MODULE)$/i.test(k)) delete env[k];
  const r = spawnSync(process.execPath, [guard.PROD_LAUNCHER, ...launch], { cwd: top, env, stdio: "inherit", windowsHide: true });
  process.exit(r.error ? 127 : r.status ?? 128);
}

const [sub, ...args] = process.argv.slice(2);
const isMain = (() => { try { return resolve(process.argv[1]) === fileURLToPath(import.meta.url) || /mju-run(\.mjs)?$/.test(process.argv[1] ?? ""); } catch { return false; } })();
if (isMain) {
  switch (sub) {
    case "check": cmdCheck(args); break;
    case "commit": cmdCommit(args); break;
    case "push": await cmdPush(args); break;
    case "steps": await cmdSteps(args); break;
    case "doctor": await cmdDoctor(args); break;
    case "audit": cmdAudit(args); break;
    case "migration-new": cmdMigrationNew(args); break;
    case "ci-rerun": cmdCiRerun(args); break;
    case "record": cmdRecord(args); break;
    case "pr-create": cmdPrCreate(args); break;
    case "prod-status": await cmdProdStatus(args); break;
    default: die(2, "하위 명령: check | commit | push | steps | doctor | audit | migration-new | ci-rerun | record | pr-create | prod-status (파일 머리말 참고)");
  }
}
