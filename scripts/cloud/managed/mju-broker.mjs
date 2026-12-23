#!/usr/bin/env node
// MJU Find 네트워크 중개자(고정본, Setup script가 /opt/mju/mju-broker.mjs로 설치). docs/operations/SESSION-SANDBOX.md.
//
// 세션의 명령은 모두 오프라인 격리(mju-sandbox.sh)에서 돈다. 클라우드 프록시는 GitHub 요청에 소유자 자격 증명을 넣으므로
// 격리 안의 코드(시험·빌드·의존성 설치 스크립트·세션이 만든 스크립트)는 GitHub에 닿으면 안 된다. 네트워크가 필요한 일은
// 격리 안의 대행 명령(/opt/mju/netbin/gh·git·npm)이 이 중개자에 요청하고, 중개자가 바깥에서 다음만 실행한다.
//   gh api …      권한 가드(permission-guard.mjs)가 allow로 판정한 호출만. 판정 없음·확인(ask)·거부는 실행하지 않는다.
//                 위임 기록(MJU-FIND-VERIFY·SECURITY·DECISION) 본문은 직접 게시하지 못하고 record로만 게시한다.
//   git push|fetch|ls-remote   origin이 이 저장소이고 로컬 git 설정이 허용 목록 안일 때만, 훅·fsmonitor·하위 모듈을 끄고.
//                 push는 가드가 allow한 것만(claude/* 브랜치, 강제 아님).
//   npm ci|install|… 공개 레지스트리에서 받기만(--ignore-scripts). 저장소에 .npmrc가 있으면 거부.
//   record        고정본 mju-run record를 중개자 환경(진짜 세션 ID)으로 실행. 세션 ID를 격리 안에서 바꿀 수 없다.
//   sign          git 커밋 서명(-Y sign -n git -f <설정된 키>)만, 처음 고정한 서명 도구로, 내용만 주고받는다(아래 "커밋 서명").
// 사용:
//   node mju-broker.mjs serve                  소켓 서버(세션 초기화·가드가 시작)
//   node mju-broker.mjs ensure                 살아 있지 않으면 시작
//   node mju-broker.mjs client <op> [인자…]    격리 안 대행 명령이 쓰는 클라이언트(op: gh git git-pull npm record sign)
//   node mju-broker.mjs exec <op> [인자…]      바깥의 신뢰된 호출자(세션 초기화)가 같은 검사로 직접 실행
import { spawn, spawnSync } from "node:child_process";
import { appendFileSync, closeSync, existsSync, lstatSync, mkdirSync, mkdtempSync, openSync, readFileSync, realpathSync, rmSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import net from "node:net";
import { dirname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { decideFull } from "./permission-guard.mjs";
import { envSession, RECORD_FLAGS, SECRET_PATTERNS } from "./mju-run.mjs";

// MJU_RUN_DIR: 시험용(격리 안의 코드가 바꿔도 자기 클라이언트가 다른 소켓을 찾을 뿐 네트워크는 얻지 못한다).
export const RUN_DIR = process.env.MJU_RUN_DIR || "/run/mju";
export const SOCKET = join(RUN_DIR, "broker.sock");
const PIDFILE = join(RUN_DIR, "broker.pid");
const LOGFILE = join(RUN_DIR, "broker.log");
const SELF = fileURLToPath(import.meta.url);
const HERE = dirname(SELF);
export const REPO = "oyueo-mm/mju-lost-found";
export const REPO_URLS = new Set([`https://github.com/${REPO}`, `https://github.com/${REPO}.git`]);
const RECORD_MARK = /MJU-FIND-(VERIFY|SECURITY|DECISION)\b/;
const ALLOWED_ROOTS = ["/home/user", "/tmp", "/mnt/project-files", "/root"];
const TIMEOUT_MS = 15 * 60 * 1000;

// ── 실행 파일 ─────────────────────────────────────────────────────────────────────────────────────────────────
// 중개자는 바깥 root로 돈다. 실행 파일은 PATH를 따르지 않고 고정 경로에서만 고른다(2026-12-17 최종 검증 B1: PATH 앞의
// ~/.local/bin·~/.cargo/bin·~/.bun/bin·/nix 프로필은 격리 안에서 쓸 수 있어 같은 이름 파일을 심으면 바깥에서 실행됐다).
// 아래 폴더는 모두 격리 안에서 읽기 전용(mju-sandbox.sh RO 목록). 자식 프로세스의 PATH도 이 폴더들만 준다.
export const SAFE_PATH = "/opt/node24/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin";
const firstFile = (list) => list.find((f) => { try { return statSync(f).isFile(); } catch { return false; } }) ?? null;
export const BINARIES = Object.freeze({
  node: ["/opt/node24/bin/node", "/usr/local/bin/node", "/usr/bin/node"],
  gh: ["/usr/local/bin/gh", "/usr/bin/gh"],
  git: ["/usr/bin/git", "/usr/local/bin/git"],
  // npm은 #!/usr/bin/env node 스크립트라 그대로 실행하면 PATH로 node를 찾는다: 고정 node로 npm-cli.js를 실행한다.
  npmCli: ["/opt/node24/lib/node_modules/npm/bin/npm-cli.js", "/usr/local/lib/node_modules/npm/bin/npm-cli.js", "/usr/lib/node_modules/npm/bin/npm-cli.js"],
});
/** 고정 경로의 실행 파일(없으면 null). */
export const bin = (name) => firstFile(BINARIES[name] ?? []);
// 실행 파일·라이브러리·설정을 고르는 환경 변수는 자식에게 넘기지 않는다(설정 env로 바깥 프로세스에 코드를 넣지 못하게).
const RISKY_ENV = /^(BASH_ENV|ENV|LD_\w+|NODE_OPTIONS|NODE_PATH|PYTHON\w*|PERL5(LIB|OPT)|RUBY(OPT|LIB)|GIT_\w+|npm_config_\w+|MJU_SANDBOXED|MJU_KEEP_ENV|MJU_USER_PATH)$/i;
/** 자식 프로세스 환경: 위험 변수를 빼고 PATH를 고정한다. */
export function safeEnv(base = process.env) {
  const env = {};
  for (const [k, v] of Object.entries(base)) if (!RISKY_ENV.test(k) && v !== undefined) env[k] = v;
  env.PATH = SAFE_PATH;
  return env;
}

// ── 검사 ─────────────────────────────────────────────────────────────────────────────────────────────────────
const deny = (reason) => ({ ok: false, reason });
const quote = (argv) => argv.map((x) => (/^[A-Za-z0-9._\/:=@,%+^-]+$/.test(x) ? x : `'${String(x).replace(/'/g, "'\\''")}'`)).join(" ");

/** 경로가 허용 루트 안의 일반 파일인지(심볼릭 링크 거부). 반환: 실제 경로 또는 null */
export function safeFile(p, cwd, { maxBytes = 1024 * 1024 } = {}) {
  try {
    const abs = resolve(cwd, p);
    const st = lstatSync(abs);
    if (!st.isFile() || st.size > maxBytes) return null;
    const real = realpathSync(abs);
    if (!ALLOWED_ROOTS.some((r) => real === r || real.startsWith(r + sep))) return null;
    if (/(^|\/)\.(config|ssh|gnupg|claude|ccr|netrc|git-credentials|npmrc)(\/|$)/.test(real) || /(^|\/)\.env(\.|$)/.test(real)) return null;
    return real;
  } catch { return null; }
}

/** gh api 인자에서 본문 원천(필드 값, @파일, --input 파일)을 읽어 위임 기록 표식·비밀값 형태를 찾는다. */
export function ghBodyIssues(args, cwd) {
  const issues = [];
  const scan = (text, what) => {
    if (RECORD_MARK.test(text)) issues.push(`${what}: 위임 기록은 mju-run record로만 게시한다`);
    for (const [name, re] of SECRET_PATTERNS) if (re.test(text)) issues.push(`${what}: ${name} 형태`);
  };
  for (let k = 0; k < args.length; k++) {
    const a = args[k];
    let v = null, kind = null;
    const m = /^(-f|-F|--raw-field|--field|--input)(=(.*))?$/.exec(a);
    if (m) { v = m[3] ?? args[k + 1]; kind = m[1]; if (m[3] === undefined) k++; }
    else if (/^-[fF].+/.test(a)) { v = a.slice(2); kind = a.slice(0, 2); }
    if (v == null) continue;
    if (kind === "--input") {
      if (v === "-") { issues.push("--input -: 표준 입력 본문은 받지 않는다"); continue; }
      const f = safeFile(v, cwd); if (!f) { issues.push(`--input ${v}: 허용된 위치의 일반 파일이 아니다`); continue; }
      scan(readFileSync(f, "utf8"), v); continue;
    }
    const eq = v.indexOf("=");
    const val = eq >= 0 ? v.slice(eq + 1) : "";
    if ((kind === "-F" || kind === "--field") && val.startsWith("@")) {
      const p = val.slice(1);
      if (p === "-") { issues.push(`${v}: 표준 입력 본문은 받지 않는다`); continue; }
      const f = safeFile(p, cwd); if (!f) { issues.push(`${v}: 허용된 위치의 일반 파일이 아니다`); continue; }
      scan(readFileSync(f, "utf8"), p); continue;
    }
    scan(val, "필드");
  }
  return issues;
}

/** 로컬 git 설정 키 허용 목록. 명령을 실행하거나 주소를 바꾸는 설정(훅·자격 증명 도우미·insteadOf·include·filter·
 *  sshCommand·fsmonitor·pushurl 등)이 하나라도 있으면 중개자는 git 네트워크 명령을 실행하지 않는다. */
export const GIT_LOCAL_KEYS = /^(core\.(repositoryformatversion|filemode|bare|logallrefupdates|ignorecase|precomposeunicode|symlinks|autocrlf|safecrlf|eol)|gc\.auto|remote\.origin\.(url|fetch|tagopt|prune)|branch\.[^\s]+\.(remote|merge|rebase|description)|user\.(name|email)|pull\.(rebase|ff)|push\.(default|autosetupremote)|fetch\.prune|advice\.[a-z]+|init\.defaultbranch|merge\.conflictstyle|rerere\.enabled|color\.[a-z.]+|diff\.renames|extensions\.objectformat)$/i;

export function gitConfigIssues(keys, originUrl) {
  const bad = keys.filter((k) => !GIT_LOCAL_KEYS.test(k));
  const out = bad.map((k) => `로컬 git 설정 ${k}은 중개자가 허용하지 않는다(git config --local --unset ${k})`);
  if (!REPO_URLS.has(String(originUrl ?? "").trim())) out.push(`origin이 ${REPO}가 아니다`);
  return out;
}

const GIT_FLAGS = {
  push: new Set(["-u", "--set-upstream", "-q", "--quiet", "-v", "--verbose", "--porcelain", "-n", "--dry-run", "--no-verify", "--progress", "--no-progress"]),
  fetch: new Set(["-q", "--quiet", "-v", "--verbose", "-p", "--prune", "--unshallow", "--no-tags", "--tags", "--progress", "--no-progress", "--update-shallow"]),
  "ls-remote": new Set(["--heads", "--tags", "--refs", "-q", "--quiet", "--exit-code", "-h", "-t", "--branches"]),
};
const REFLIKE = /^\+?[A-Za-z0-9._\/@-]+(:[A-Za-z0-9._\/-]+)?$/;

/** git 인자 검사(순수). 반환 { ok, reason } */
export function checkGitArgs(argv) {
  const [sub, ...rest] = argv;
  const flags = GIT_FLAGS[sub];
  if (!flags) return deny(`git ${sub ?? ""}: 중개자는 push·fetch·ls-remote만 실행한다(나머지는 격리 안에서 바로)`);
  const pos = [];
  for (let k = 0; k < rest.length; k++) {
    const a = rest[k];
    if (a.startsWith("-")) {
      if (sub === "fetch" && /^--depth=\d{1,6}$/.test(a)) continue;
      if (sub === "fetch" && a === "--depth" && /^\d{1,6}$/.test(rest[k + 1] ?? "")) { k++; continue; }
      if (!flags.has(a)) return deny(`git ${sub} ${a}: 허용하지 않는 옵션`);
      continue;
    }
    pos.push(a);
  }
  if (pos.length && pos[0] !== "origin") return deny(`git ${sub}: 원격은 origin만`);
  for (const r of pos.slice(1)) if (!REFLIKE.test(r) || r.includes("..")) return deny(`git ${sub}: 참조 ${r} 형식`);
  if (sub === "push" && pos.length < 2) return deny("git push: 대상 브랜치를 적는다(git push -u origin claude/<이름>)");
  // 원격을 적지 않은 fetch·ls-remote도 origin으로 고정한다(branch.<이름>.remote 값이 다른 주소를 가리키지 못하게).
  return { ok: true, argv: pos.length ? argv : [...argv, "origin"] };
}

export const NPM_NET = new Set(["ci", "install", "i", "add", "update", "view", "info", "show", "outdated", "audit"]);
const NPM_FLAGS = new Set(["--save-dev", "-D", "--save-exact", "-E", "--no-save", "--save", "-S", "--save-optional", "-O", "--legacy-peer-deps", "--no-audit", "--no-fund", "--prefer-offline", "--json", "--omit=dev", "--omit=optional", "--include=dev", "--ignore-scripts", "--dry-run", "--package-lock-only", "--workspaces=false"]);
const NPM_PKG = /^(@[a-z0-9._-]+\/)?[a-z0-9._-]+(@[A-Za-z0-9.^~<>=*|+ -]+)?$/;
export function checkNpmArgs(argv) {
  const [sub, ...rest] = argv;
  if (!NPM_NET.has(sub)) return deny(`npm ${sub ?? ""}: 중개자가 실행하지 않는 명령(격리 안에서 바로 실행된다)`);
  for (const a of rest) {
    if (a.startsWith("-")) {
      if (NPM_FLAGS.has(a) || /^--audit-level=(low|moderate|high|critical)$/.test(a)) continue;
      return deny(`npm ${sub} ${a}: 허용하지 않는 옵션`);
    }
    if (["view", "info", "show"].includes(sub) && /^[A-Za-z0-9._\[\]-]+$/.test(a)) continue;
    if (!NPM_PKG.test(a)) return deny(`npm ${sub} ${a}: 공개 레지스트리 패키지 이름이 아니다(git·파일·URL 의존성 거부)`);
  }
  if (sub === "audit" && rest.some((a) => a === "fix")) return deny("npm audit fix는 실행하지 않는다");
  return { ok: true };
}

function gitOut(args, cwd) {
  const git = bin("git"); if (!git) return null;
  const r = spawnSync(git, ["-c", "core.fsmonitor=false", "-c", "core.hooksPath=/dev/null", ...args], { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 5000, env: gitEnv() });
  return r.status === 0 ? r.stdout : null;
}
function gitEnv() {
  const env = safeEnv();
  env.GIT_CONFIG_GLOBAL = existsSync("/root/.gitconfig") ? "/root/.gitconfig" : "/dev/null";
  env.GIT_TERMINAL_PROMPT = "0";
  return env;
}

/** 요청 하나를 검사해 실행 계획을 만든다. 반환 { ok:false, reason } | { ok:true, file, args, cwd, env } */
export function plan(op, argv, cwd0) {
  if (!Array.isArray(argv) || argv.some((x) => typeof x !== "string" || x.length > 20000 || x.includes("\0"))) return deny("인자 형식");
  let cwd;
  try { cwd = realpathSync(cwd0 || "/"); } catch { return deny("작업 폴더가 없다"); }
  if (!ALLOWED_ROOTS.some((r) => cwd === r || cwd.startsWith(r + sep))) return deny(`작업 폴더 ${cwd}는 허용 범위 밖`);
  const env = { ...safeEnv(), GH_PROMPT_DISABLED: "1", GH_PAGER: "", GH_NO_UPDATE_NOTIFIER: "1", NO_COLOR: "1" };
  switch (op) {
    case "gh": {
      if (argv[0] !== "api") return deny("gh: 중개자는 gh api만 실행한다");
      const d = decideFull(`gh ${quote(argv)}`, { cwd });
      if (d.decision !== "allow") return deny(`권한 가드 판정 ${d.decision ?? "없음"}: ${d.reason || "허용 목록 밖"}`);
      const issues = ghBodyIssues(argv.slice(1), cwd);
      if (issues.length) return deny(issues.join("; "));
      const gh = bin("gh"); if (!gh) return deny("gh가 없다");
      return { ok: true, file: gh, args: argv, cwd, env };
    }
    case "git": {
      const c = checkGitArgs(argv); if (!c.ok) return c;
      const top = gitOut(["rev-parse", "--show-toplevel"], cwd)?.trim();
      if (!top) return deny("git 저장소 안에서 실행한다");
      const keys = (gitOut(["config", "--local", "--list", "--name-only"], top) ?? "").split("\n").filter(Boolean);
      const wt = gitOut(["config", "--worktree", "--list", "--name-only"], top);
      if (wt && wt.trim()) keys.push(...wt.split("\n").filter(Boolean));
      const issues = gitConfigIssues(keys, gitOut(["config", "--local", "--get", "remote.origin.url"], top));
      if (issues.length) return deny(issues.join("; "));
      if (argv[0] === "push") {
        const d = decideFull(`git ${quote(argv)}`, { cwd: top });
        if (d.decision !== "allow") return deny(`권한 가드 판정 ${d.decision ?? "없음"}: ${d.reason || "허용 목록 밖"}`);
      }
      const git = bin("git"); if (!git) return deny("git이 없다");
      const hard = ["-c", "core.hooksPath=/dev/null", "-c", "core.fsmonitor=false", "-c", "protocol.allow=never", "-c", "protocol.https.allow=always",
        "-c", "fetch.recurseSubmodules=false", "-c", "submodule.recurse=false", "-c", "credential.helper=", "-c", "core.askPass=", "-c", "core.sshCommand=false"];
      return { ok: true, file: git, args: [...hard, ...c.argv], cwd: top, env: gitEnv() };
    }
    case "npm": {
      const c = checkNpmArgs(argv); if (!c.ok) return c;
      const top = gitOut(["rev-parse", "--show-toplevel"], cwd)?.trim() ?? cwd;
      for (let d = cwd; ; d = dirname(d)) { if (existsSync(join(d, ".npmrc"))) return deny(`${join(d, ".npmrc")}가 있어 npm을 실행하지 않는다(레지스트리·git 경로 변경 방지)`); if (d === top || d === dirname(d)) break; }
      const node = bin("node"), npmCli = bin("npmCli"); if (!node || !npmCli) return deny("npm이 없다");
      const extra = ["ci", "install", "i", "add", "update"].includes(argv[0]) ? ["--ignore-scripts", "--no-audit", "--no-fund"] : [];
      return { ok: true, file: node, args: [npmCli, ...argv.filter((a) => a !== "--ignore-scripts"), ...extra], cwd, env: { ...env, npm_config_ignore_scripts: "true", npm_config_userconfig: existsSync("/root/.npmrc") ? "/root/.npmrc" : "/dev/null" } };
    }
    case "record": {
      const [kind, ...rest] = argv;
      if (!["verify", "security", "decision"].includes(kind) || rest.length % 2) return deny("record 인자");
      for (let k = 0; k < rest.length; k += 2) {
        if (!RECORD_FLAGS.has(rest[k])) return deny(`record ${rest[k]}: 알 수 없는 인자`);
        if (rest[k] === "--details-file" && !safeFile(rest[k + 1], cwd, { maxBytes: 200 * 1024 })) return deny("--details-file: 허용된 위치의 일반 파일이 아니다");
        // 세션 ID는 중개자 환경의 값이 기준이다(격리 안에서 다른 세션을 사칭하지 못한다). mju-run record도 같은 검사를 한다.
        if (rest[k] === "--session" && envSession() && rest[k + 1] !== envSession()) return deny("--session: 이 세션의 ID가 아니다");
      }
      const node = bin("node"); if (!node) return deny("node가 없다");
      return { ok: true, file: node, args: [join(HERE, "mju-run.mjs"), "record", ...argv], cwd, env: { ...env, MJU_BROKER_CHILD: "1" } };
    }
    default: return deny(`알 수 없는 요청 ${op}`);
  }
}

// ── 커밋 서명(sign) ──────────────────────────────────────────────────────────────────────────────────────────
// 클라우드 환경의 서명 도구(전역 git 설정 gpg.ssh.program)는 바깥 네트워크 이름공간의 로컬 서버에 서명을 요청해 오프라인 격리
// 안에서는 실패한다. 격리 안 netbin/code-sign이 서명할 내용(최대 SIGN_MAX)만 보내면, 중개자가 고정한 서명 도구를 자기 전용 폴더에서
// git과 같은 인자로 실행해 서명을 돌려준다. 격리 안의 경로를 바깥에서 읽거나 쓰지 않는다(심볼릭 링크로 바깥 파일을 덮어쓰지 못하게).
// 서명 도구는 처음 한 번 고정한다(SIGNER_PIN): /tmp/code-sign 같은 링크는 격리 안에서 바꿀 수 있으므로 실제 경로가 /opt 아래
// (격리 안에서 읽기 전용) 일반 실행 파일일 때만, /opt/mju는 제외. 서명 능력은 격리 전 세션과 같다(이 세션의 커밋 서명).
export const SIGN_MAX = 128 * 1024;
export const SIGNER_PIN = join(RUN_DIR, "signer");
function globalGit(key) {
  const v = gitOut(["config", "--global", "--get", key], "/");
  return v == null ? null : v.trim() || null;
}
/** 고정된 서명 도구(없으면 처음 한 번 전역 설정에서 정한다). 반환: { path, argv0 } 또는 null.
 *  argv0: 설정에 적힌 이름(클라우드 서명 도구는 한 실행 파일이 호출 이름으로 기능을 고른다: /tmp/code-sign → environment-manager). */
export function signer({ pin = SIGNER_PIN, program = () => globalGit("gpg.ssh.program") } = {}) {
  const ok = (p) => {
    try { const st = statSync(p); return st.isFile() && (st.mode & 0o111) !== 0 && p.startsWith("/opt/") && !p.startsWith("/opt/mju/"); } catch { return false; }
  };
  const read = () => {
    try {
      const [p, a] = readFileSync(pin, "utf8").split("\n");
      return ok(p) && /^[A-Za-z0-9._-]{1,64}$/.test(a ?? "") ? { path: p, argv0: a } : null;
    } catch { return undefined; }
  };
  const cur = read(); if (cur !== undefined) return cur;
  const prog = program(); if (!prog) return null;
  let real; try { real = realpathSync(prog); } catch { return null; }
  const argv0 = prog.split("/").pop();
  if (!ok(real) || !/^[A-Za-z0-9._-]{1,64}$/.test(argv0)) return null;
  try { writeFileSync(pin, `${real}\n${argv0}\n`, { mode: 0o644, flag: "wx" }); } catch { /* 다른 프로세스가 먼저 고정 */ }
  return read() ?? null;
}
/** git이 서명 도구를 부르는 인자(-Y sign -n git -f <키> <파일>)인지와 키가 전역 설정의 서명 키인지(순수). */
export function checkSignArgs(argv, key) {
  if (!Array.isArray(argv) || argv.length !== 7) return deny("sign: git 서명 인자 형식(-Y sign -n git -f <키> <파일>)이 아니다");
  const [y, s, n, ns, f, k] = argv;
  if (y !== "-Y" || s !== "sign" || n !== "-n" || ns !== "git" || f !== "-f") return deny("sign: git 커밋 서명(-Y sign -n git)만 한다");
  if (!key || k !== key) return deny("sign: 설정된 서명 키가 아니다");
  return { ok: true };
}
function signRequest(req, send, sock) {
  const done = (c) => { send({ t: "x", c }); sock.end(); };
  const key = globalGit("user.signingkey");
  const c = checkSignArgs(req.argv, key);
  const data = typeof req.data === "string" ? Buffer.from(req.data, "base64") : null;
  const reason = !c.ok ? c.reason : !data || data.length > SIGN_MAX ? "sign: 서명할 내용 형식·크기" : globalGit("gpg.format") !== "ssh" ? "sign: gpg.format이 ssh가 아니다" : null;
  const prog = reason ? null : signer();
  log({ op: "sign", bytes: data?.length ?? null, ok: !reason && !!prog, reason: reason ?? (prog ? undefined : "서명 도구 없음") });
  if (reason || !prog) { send({ t: "deny", m: reason ?? "sign: 고정된 서명 도구가 없다" }); sock.end(); return; }
  let dir;
  try {
    dir = mkdtempSync(join(RUN_DIR, "sign-"));
    const file = join(dir, "buffer");
    writeFileSync(file, data, { mode: 0o600 });
    const r = spawnSync(prog.path, ["-Y", "sign", "-n", "git", "-f", key, file], { argv0: prog.argv0, cwd: dir, env: safeEnv(), timeout: 120000, stdio: ["ignore", "pipe", "pipe"], maxBuffer: 1024 * 1024 });
    if (r.stderr?.length) send({ t: "e", d: r.stderr.toString("base64") });
    if (r.status === 0 && existsSync(`${file}.sig`)) send({ t: "sig", d: readFileSync(`${file}.sig`).toString("base64") });
    done(r.status ?? 1);
  } catch (e) { send({ t: "e", d: Buffer.from(`${e.message}\n`).toString("base64") }); done(1); }
  finally { if (dir) rmSync(dir, { recursive: true, force: true }); }
}

function log(entry) {
  try { appendFileSync(LOGFILE, JSON.stringify({ t: new Date().toISOString(), ...entry }).slice(0, 2000) + "\n", { mode: 0o600 }); } catch { /* 무시 */ }
}

// ── 서버 ─────────────────────────────────────────────────────────────────────────────────────────────────────
function serve() {
  mkdirSync(RUN_DIR, { recursive: true, mode: 0o700 });
  try { unlinkSync(SOCKET); } catch { /* 없음 */ }
  const server = net.createServer((sock) => {
    let buf = "", started = false;
    const send = (o) => { try { sock.write(JSON.stringify(o) + "\n"); } catch { /* 끊김 */ } };
    sock.on("error", () => {});
    sock.on("data", (d) => {
      if (started) return;
      buf += d.toString("utf8");
      if (buf.length > 256 * 1024) { sock.destroy(); return; }
      const nl = buf.indexOf("\n");
      if (nl < 0) return;
      started = true;
      let req; try { req = JSON.parse(buf.slice(0, nl)); } catch { send({ t: "deny", m: "요청 형식" }); sock.end(); return; }
      if (req.op === "sign") { signRequest(req, send, sock); return; }
      const p = plan(req.op, req.argv, req.cwd);
      log({ op: req.op, argv: (req.argv ?? []).slice(0, 12).map((x) => String(x).slice(0, 120)), cwd: req.cwd, ok: p.ok, reason: p.reason });
      if (!p.ok) { send({ t: "deny", m: p.reason }); sock.end(); return; }
      const child = spawn(p.file, p.args, { cwd: p.cwd, env: p.env, stdio: ["ignore", "pipe", "pipe"] });
      const timer = setTimeout(() => child.kill("SIGKILL"), TIMEOUT_MS);
      child.stdout.on("data", (b) => send({ t: "o", d: b.toString("base64") }));
      child.stderr.on("data", (b) => send({ t: "e", d: b.toString("base64") }));
      child.on("error", (e) => { clearTimeout(timer); send({ t: "e", d: Buffer.from(`${e.message}\n`).toString("base64") }); send({ t: "x", c: 127 }); sock.end(); });
      child.on("close", (code, sig) => { clearTimeout(timer); log({ op: req.op, exit: code, sig }); send({ t: "x", c: code ?? 128 }); sock.end(); });
      sock.on("close", () => { if (child.exitCode === null) child.kill("SIGTERM"); });
    });
  });
  // 서명 도구를 격리 안 코드가 돌기 전에(세션 초기화가 중개자를 시작할 때) 고정한다. mju-sandbox.sh가 이 경로에 대행 명령을 덧씌운다.
  signer();
  server.listen(SOCKET, () => { writeFileSync(PIDFILE, String(process.pid), { mode: 0o600 }); log({ op: "serve", pid: process.pid }); });
}

export function alive() {
  try { const pid = Number(readFileSync(PIDFILE, "utf8")); if (!pid) return false; process.kill(pid, 0); return existsSync(SOCKET); } catch { return false; }
}
export function ensure() {
  if (alive()) return true;
  mkdirSync(RUN_DIR, { recursive: true, mode: 0o700 });
  const fd = openSync(LOGFILE, "a", 0o600);
  const child = spawn(bin("node") ?? process.execPath, [SELF, "serve"], { detached: true, stdio: ["ignore", fd, fd], env: safeEnv() });
  child.unref(); closeSync(fd);
  const until = Date.now() + 3000, tick = new Int32Array(new SharedArrayBuffer(4));
  while (Date.now() < until) { if (existsSync(SOCKET)) return true; Atomics.wait(tick, 0, 0, 50); }
  return existsSync(SOCKET);
}

// ── 클라이언트(격리 안) ───────────────────────────────────────────────────────────────────────────────────────
function client(op, argv) {
  // sign: 서명할 내용은 격리 안에서 읽어 요청에 싣고, 돌아온 서명은 격리 안에서 <파일>.sig로 쓴다(git이 읽는 위치).
  let data, sigPath;
  if (op === "sign") {
    sigPath = `${argv.at(-1)}.sig`;
    try { const b = readFileSync(argv.at(-1)); if (b.length > SIGN_MAX) throw new Error("too large"); data = b.toString("base64"); }
    catch (e) { process.stderr.write(`MJU-BROKER: 서명할 파일을 읽지 못했다(${e.message})\n`); return Promise.resolve(2); }
  }
  return new Promise((done) => {
    const sock = net.connect(SOCKET);
    let buf = "", code = null;
    sock.on("error", (e) => { process.stderr.write(`MJU-SANDBOX: 네트워크 중개자에 연결하지 못했다(${e.code}). 다음 명령 때 권한 가드가 다시 시작한다\n`); done(125); });
    sock.on("connect", () => sock.write(JSON.stringify({ v: 1, op, argv, cwd: process.cwd(), ...(data ? { data } : {}) }) + "\n"));
    sock.on("data", (d) => {
      buf += d.toString("utf8");
      let nl;
      while ((nl = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, nl); buf = buf.slice(nl + 1);
        let f; try { f = JSON.parse(line); } catch { continue; }
        if (f.t === "o") process.stdout.write(Buffer.from(f.d, "base64"));
        else if (f.t === "e") process.stderr.write(Buffer.from(f.d, "base64"));
        else if (f.t === "sig" && sigPath) writeFileSync(sigPath, Buffer.from(f.d, "base64"));
        else if (f.t === "x") code = f.c;
        else if (f.t === "deny") { process.stderr.write(`MJU-BROKER 거부: ${f.m}\n`); code = 126; }
      }
    });
    sock.on("close", () => done(code ?? 125));
  });
}

/** git pull = 중개자 fetch + 격리 안 merge/rebase(로컬). 지원: git pull [--rebase|--no-rebase|--ff-only|-q] [origin [브랜치]] */
async function gitPull(argv) {
  const opts = argv.filter((a) => a.startsWith("-")), pos = argv.filter((a) => !a.startsWith("-"));
  if (opts.some((o) => !["--rebase", "--no-rebase", "--ff-only", "-q", "--quiet", "--no-edit"].includes(o))) { process.stderr.write("MJU-BROKER: git pull 옵션은 --rebase --no-rebase --ff-only -q만\n"); return 2; }
  const fetchArgs = ["fetch", ...(opts.includes("-q") || opts.includes("--quiet") ? ["-q"] : []), ...(pos.length ? pos : [])];
  const f = await client("git", fetchArgs);
  if (f !== 0) return f;
  const git = bin("git") ?? "git";
  const local = opts.includes("--rebase") ? ["rebase", "FETCH_HEAD"] : ["merge", "--no-edit", ...(opts.includes("--ff-only") ? ["--ff-only"] : []), "FETCH_HEAD"];
  return spawnSync(git, local, { stdio: "inherit" }).status ?? 1;
}

// 출력이 다 나간 뒤에 끝낸다. 부모가 파이프로 읽으면(execFile) 쓰기가 비동기라, 바로 process.exit하면 큰 응답의 끝이 잘리고도 종료 코드
// 0이 된다(2026-12-21 실측: 약 1.3MB 응답이 잘려 ops-brief.mjs가 JSON 오류로 5번 중 2번 실패).
export async function exitAfterFlush(code) {
  await Promise.all([process.stdout, process.stderr].map((s) => new Promise((r) => s.write("", () => r(undefined)))));
  process.exit(code);
}

async function main() {
  const [cmd, op, ...argv] = process.argv.slice(2);
  if (cmd === "serve") return serve();
  if (cmd === "ensure") { process.exit(ensure() ? 0 : 1); }
  if (cmd === "client") return exitAfterFlush(op === "git-pull" ? await gitPull(argv) : await client(op, argv));
  if (cmd === "exec") {
    if (process.env.MJU_SANDBOXED) { process.stderr.write("MJU-BROKER: exec는 격리 밖의 신뢰된 호출자만\n"); process.exit(126); }
    const p = plan(op, argv, process.cwd());
    if (!p.ok) { process.stderr.write(`MJU-BROKER 거부: ${p.reason}\n`); process.exit(126); }
    process.exit(spawnSync(p.file, p.args, { cwd: p.cwd, env: p.env, stdio: "inherit" }).status ?? 1);
  }
  process.stderr.write("사용: mju-broker.mjs serve | ensure | client <op> … | exec <op> …\n");
  process.exit(2);
}
const isMain = (() => { try { return realpathSync(process.argv[1]) === realpathSync(SELF); } catch { return false; } })();
if (isMain) main();
