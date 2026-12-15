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
// 종료 코드: 실행한 명령의 종료 코드를 그대로 보존한다. 하네스 자체 오류: 2(사용법), 3(전제 조건), 4(비밀값 검사), 5(병합 충돌),
// 6(판정 거부), 7(사후 검증 실패).
import { spawnSync } from "node:child_process";
import { readFileSync, existsSync, statSync, realpathSync } from "node:fs";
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

const [sub, ...args] = process.argv.slice(2);
const isMain = (() => { try { return resolve(process.argv[1]) === fileURLToPath(import.meta.url) || /mju-run(\.mjs)?$/.test(process.argv[1] ?? ""); } catch { return false; } })();
if (isMain) {
  switch (sub) {
    case "check": cmdCheck(args); break;
    case "commit": cmdCommit(args); break;
    case "push": await cmdPush(args); break;
    case "steps": await cmdSteps(args); break;
    default: die(2, "하위 명령: check | commit | push | steps (파일 머리말 참고)");
  }
}
