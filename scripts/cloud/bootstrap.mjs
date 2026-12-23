#!/usr/bin/env node
// 권한 인프라 Bootstrap·Self-update(클라우드 쪽). 사람이 커밋 해시·SHA256 을 옮겨 적지 않게, 병합된 커밋에서 값을 계산한다.
//
//   node scripts/cloud/bootstrap.mjs status [--remote <url>]
//       이 컨테이너에 설치된 정책(/etc/claude-code, /opt/mju)이 원격 vercel 최신 커밋의 env-setup.sh 와 같은지 본다.
//       종료 코드 0 최신, 10 갱신 필요(또는 설치 안 됨), 2 사용법·원격 오류.
//   node scripts/cloud/bootstrap.mjs loader [--commit <40자리>] [--remote <url>] [--out <파일>]
//       claude.ai 환경 Setup script 에 넣을 로더를 만든다. 커밋을 주지 않으면 원격 vercel 최신 커밋을 쓴다.
//       커밋은 원격 vercel 의 실제 끝(고정 주소 ls-remote)에 병합된 것이어야 한다. 로컬 origin/vercel 은 믿지 않는다.
//       로더 틀(scripts/cloud/setup-loader.sh)과 env-setup.sh 는 모두 그 커밋(또는 원격 최신)의 내용을 쓴다(작업 트리 아님).
//
// Windows 쪽은 scripts/cloud/windows/install-managed.ps1(-Status·-Apply·-Restore)이 같은 일을 한다.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, realpathSync, writeFileSync } from "node:fs";

export const DEFAULT_REMOTE = "https://github.com/oyueo-mm/mju-lost-found.git";
const BRANCH = "vercel";
export const INSTALLED = {
  "managed-settings": "/etc/claude-code/managed-settings.json",
  "session-init": "/opt/mju/session-init.sh",
  "permission-guard": "/opt/mju/permission-guard.mjs",
  "mju-run": "/opt/mju/mju-run.mjs",
  // 2026-12-17 결정 D: 세션 격리 실행기·네트워크 중계기(docs/operations/HARDENING.md)
  "mju-broker": "/opt/mju/mju-broker.mjs",
  "mju-sandbox": "/opt/mju/mju-sandbox.sh",
  "mju-shell": "/opt/mju/mju-shell.sh",
};

const sha = (b) => createHash("sha256").update(b).digest("hex");
function git(args, opts = {}) {
  return execFileSync("git", args, { encoding: opts.buffer ? null : "utf8", stdio: ["ignore", "pipe", "pipe"], maxBuffer: 64 << 20, cwd: opts.cwd });
}
const gitOk = (args, cwd) => { try { git(args, { cwd }); return true; } catch { return false; } };

export function remoteTip(remote, cwd) {
  const out = git(["ls-remote", remote, `refs/heads/${BRANCH}`], { cwd }).trim().split(/\s+/)[0];
  if (!/^[0-9a-f]{40}$/.test(out ?? "")) throw new Error(`원격 ${BRANCH} 의 커밋을 읽지 못했다`);
  return out;
}
function ensureObject(rev, remote, cwd) {
  if (gitOk(["cat-file", "-e", `${rev}^{commit}`], cwd)) return;
  git(["fetch", "-q", remote, `refs/heads/${BRANCH}`], { cwd });
  if (!gitOk(["cat-file", "-e", `${rev}^{commit}`], cwd)) throw new Error(`커밋 ${rev} 을 받지 못했다`);
}
export function headerHashes(envSetup) {
  const line = String(envSetup).split("\n").find((l) => l.startsWith("# managed-settings sha256(12)=")) ?? "";
  return Object.fromEntries([...line.matchAll(/([a-z-]+) sha256\(12\)=([0-9a-f]{12})/g)].map((m) => [m[1], m[2]]));
}

// 병합된 커밋에서 로더를 만든다. 반환 { commit, tip, sha256, header, loader }
/** @param {{ commit?: string | null, remote?: string, cwd?: string }} [opts] */
export function buildLoader({ commit = null, remote = DEFAULT_REMOTE, cwd = process.cwd() } = {}) {
  if (commit !== null && !/^[0-9a-f]{40}$/.test(commit)) throw new Error("--commit 은 40자리 커밋이어야 한다");
  const tip = remoteTip(remote, cwd);
  ensureObject(tip, remote, cwd);
  const c = commit ?? tip;
  ensureObject(c, remote, cwd);
  if (!gitOk(["merge-base", "--is-ancestor", c, tip], cwd)) throw new Error(`커밋 ${c} 이 원격 ${BRANCH} 에 병합되어 있지 않다`);
  const env = git(["show", `${c}:scripts/cloud/env-setup.sh`], { cwd, buffer: true });
  const digest = sha(env);
  // 로더 틀: 그 커밋의 것, 없으면(틀이 생기기 전 커밋) 원격 최신의 것
  let tpl;
  try { tpl = git(["show", `${c}:scripts/cloud/setup-loader.sh`], { cwd }); } catch { tpl = git(["show", `${tip}:scripts/cloud/setup-loader.sh`], { cwd }); }
  if (!tpl.includes("COMMIT=__COMMIT__") || !tpl.includes("SHA256=__SHA256__")) throw new Error("로더 틀 형식이 다르다");
  const loader = tpl.replace("COMMIT=__COMMIT__", `COMMIT=${c}`).replace("SHA256=__SHA256__", `SHA256=${digest}`);
  return { commit: c, tip, sha256: digest, header: headerHashes(env.toString("utf8")), loader };
}

// 설치된 정책과 원격 최신 비교. 반환 { state: "latest"|"update"|"missing", installed, expected, tip }
/** @param {{ remote?: string, cwd?: string, installed?: Record<string, string> }} [opts] */
export function status({ remote = DEFAULT_REMOTE, cwd = process.cwd(), installed = INSTALLED } = {}) {
  const tip = remoteTip(remote, cwd);
  ensureObject(tip, remote, cwd);
  const expected = headerHashes(git(["show", `${tip}:scripts/cloud/env-setup.sh`], { cwd }));
  const got = {};
  for (const [k, p] of Object.entries(installed)) got[k] = existsSync(p) ? sha(readFileSync(p)).slice(0, 12) : null;
  const keys = Object.keys(expected);
  if (!keys.length) throw new Error("원격 env-setup.sh 에 해시 머리말이 없다");
  const state = keys.every((k) => got[k] === null) ? "missing" : keys.every((k) => got[k] === expected[k]) ? "latest" : "update";
  return { state, installed: got, expected, tip };
}

function main(argv) {
  const [sub, ...rest] = argv;
  const opt = (n) => { const i = rest.indexOf(`--${n}`); return i >= 0 ? rest[i + 1] : null; };
  const known = new Set(["--commit", "--remote", "--out"]);
  for (let i = 0; i < rest.length; i += 2) if (!known.has(rest[i]) || rest[i + 1] === undefined) { console.error(`모르는 인자: ${rest[i]}`); return 2; }
  const remote = opt("remote") ?? DEFAULT_REMOTE;
  try {
    if (sub === "status") {
      const s = status({ remote });
      console.log(JSON.stringify(s, null, 1));
      console.log(s.state === "latest" ? "최신: 설치된 정책이 원격 vercel 최신과 같다" : s.state === "missing" ? "설치 안 됨" : `갱신 필요: 원격 최신 ${s.tip.slice(0, 12)} 의 정책과 다르다. loader 로 새 로더를 만든다`);
      return s.state === "latest" ? 0 : 10;
    }
    if (sub === "loader") {
      const r = buildLoader({ commit: opt("commit"), remote });
      const out = opt("out");
      if (out) writeFileSync(out, r.loader);
      else process.stdout.write(r.loader);
      console.error(JSON.stringify({ commit: r.commit, tip: r.tip, sha256: r.sha256, header: r.header, out }, null, 1));
      return 0;
    }
  } catch (e) { console.error(`bootstrap: ${e.message.split("\n")[0]}`); return 2; }
  console.error("사용법: bootstrap.mjs status | loader [--commit <40자리>] [--out <파일>] [--remote <url>]");
  return 2;
}

// 직접 실행 판정: import.meta.filename 은 process.argv[1] 과 같은 플랫폼 경로 형식이다(Windows·공백·한글 경로 포함).
const isMain = (() => { try { return realpathSync(process.argv[1]) === realpathSync(import.meta.filename); } catch { return false; } })();
if (isMain) process.exit(main(process.argv.slice(2)));
