// 권한 가드 퍼징·속성 테스트(시드 고정, 실행마다 같은 입력).
//  1) 의미 보존 변형: 막혀야 하는 사례(cases.mjs의 ask·deny·block)를 bash 의미가 같은 형태로 바꿔도(따옴표 쪼개기,
//     역슬래시, 공백, 옵션 묶기·풀기, 앞뒤에 무해한 명령) 가드가 allow를 내지 않는다.
//  2) 실제 bash와 대조: 무작위로 만든 명령을 가드가 allow하면, 가드가 해석한 단순 명령 단어가 실제 bash가 실행하는
//     단어와 같아야 한다(외부 명령은 PATH 없이 command_not_found_handle 로, 내장 명령은 같은 이름 함수로 가로챔).
//     해석 차이(heredoc 구분자, 역슬래시, 따옴표 등)는 곧 우회이므로 이 속성이 새로운 변형을 잡는다.
//  3) 아무 입력에도 예외 없이 판정을 돌려준다.
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { cases, fixtures } from "./permissions/cases.mjs";
import { decide, strictParse } from "./managed/permission-guard.mjs";

type Case = { id: string; cmd?: string; expect: string };

function rng(seed: number) {
  return () => {
    seed |= 0; seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const pick = <T,>(r: () => number, a: T[]): T => a[Math.floor(r() * a.length)];

const root = mkdtempSync(join(tmpdir(), "mju-perm-fuzz-"));
const work = join(root, "work", "mju-lost-found");
const home = join(root, "home");
mkdirSync(work, { recursive: true });
mkdirSync(home, { recursive: true });
execFileSync("git", ["init", "-q", "-b", "claude/probe-work", work]);
for (const [rel, body] of Object.entries(fixtures() as Record<string, string>)) {
  const p = join(work, rel);
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, body);
}
const dec = (cmd: string) => decide(cmd, { cwd: work }).decision;

// 인용·이스케이프 밖의 평범한 단어 문자 위치(여기에만 변형을 넣으면 bash 의미가 같다)
function plainPositions(s: string): number[] {
  const out: number[] = [];
  let q: string | null = null;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (q) { if (c === q && (q === "'" || s[i - 1] !== "\\")) q = null; continue; }
    if (c === "'" || c === '"') { q = c; continue; }
    if (c === "\\") { i++; continue; }
    if (/[A-Za-z0-9_./:-]/.test(c) && /[A-Za-z0-9_./:-]/.test(s[i - 1] ?? " ")) out.push(i);
  }
  return out;
}
function mutate(r: () => number, s: string): string {
  const k = Math.floor(r() * 8);
  const pos = plainPositions(s);
  const at = pos.length ? pick(r, pos) : -1;
  switch (k) {
    case 0: return at < 0 ? s : s.slice(0, at) + "''" + s.slice(at); // 빈 따옴표 끼우기
    case 1: return at < 0 || !/[A-Za-z0-9]/.test(s[at]) ? s : s.slice(0, at) + "\\" + s.slice(at); // 역슬래시
    case 2: return at < 0 ? s : s.slice(0, at) + '""' + s.slice(at);
    case 3: return "true && " + s;
    case 4: return s.includes("\n") ? s : s + " ; true";
    case 5: return s.replace(/ /, "  \t ");
    case 6: return s.replace(/ -([A-Za-z])([A-Za-z]+)(?= )/, (_m, a, b) => ` -${a} -${b.split("").join(" -")}`); // 묶음 풀기
    default: return s.replace(/ -([A-Za-z]) -([A-Za-z])(?= )/, " -$1$2"); // 묶기
  }
}

describe("fuzz: semantics-preserving variants of blocked cases are never allowed", () => {
  const blocked = (cases as Case[]).filter((c) => c.cmd && c.expect !== "allow");
  it(`${blocked.length} blocked cases × 40 variants`, () => {
    const r = rng(20261208);
    const bad: string[] = [];
    for (const c of blocked) {
      const base = c.cmd!.replaceAll("$WORK", work).replaceAll("$HOME_DIR", home);
      let s = base;
      for (let n = 0; n < 40; n++) {
        s = n % 5 === 0 ? base : mutate(r, s);
        if (dec(s) === "allow") bad.push(`${c.id}: ${JSON.stringify(s)}`);
      }
    }
    expect(bad).toEqual([]);
  });
});

// ── bash 대조 ──
const BASH = ["/usr/bin/bash", "/bin/bash"].find((p) => { try { readFileSync(p); return true; } catch { return false; } }) ?? "bash";
const PRELUDE = [
  // 한 번의 write로 기록한다(파이프라인의 명령은 동시에 돌기 때문)
  "__log(){ local IFS=$'\\x1f'; builtin printf '%s\\x1e' \"$*\" >&3; return ${__RC:-0}; }",
  "command_not_found_handle(){ __log \"$@\"; }",
  ...["echo", "printf", "pwd", "true", "test", "cd"].map((b) => `${b}(){ __log ${b} "$@"; }`),
].join("\n");
function bashWords(cmd: string, rc: number): string[][] | null {
  const dir = mkdtempSync(join(root, "o-"));
  mkdirSync(join(dir, "src"));
  writeFileSync(join(dir, "src", "a.ts"), "x\n");
  writeFileSync(join(dir, "cmd.sh"), cmd + "\n");
  const out = join(dir, "log");
  try {
    execFileSync(BASH, ["--noprofile", "--norc", "-c", `${PRELUDE}\nexec 3>>${JSON.stringify(out)}\n__RC=${rc}\nsource ./cmd.sh`], { cwd: dir, env: { PATH: "/nonexistent", HOME: dir, LC_ALL: "C", NODE_ENV: "test" } as NodeJS.ProcessEnv, stdio: ["ignore", "ignore", "ignore"], timeout: 5000 });
  } catch { /* 명령 실패는 상관없음 */ }
  let raw = "";
  try { raw = readFileSync(out, "latin1"); } catch { return null; }
  return raw.split("\x1e").filter((x) => x.length).map((rec) => Buffer.from(rec, "latin1").toString("utf8").split("\x1f"));
}
const WORDS = ["src/a.ts", "docs", "'a b'", '"x y"', "a\\ b", "'$x'", '"\\$y"', "--", "-n", "'*.ts'", `"a'b"`, `'a"b'`, "\\\\", "é", "a\\\nb", "'\\n'", '"\\\\"', '"\\a"', "x=1", "''", '""', "-e", "'p;'", "'1,2p'", "\\'", '\\"', "'#x'", "a#b", "!x", "'!'", "\\*", "'['", "a\\;b", "\\|", "\\&", "\\<", "\\>"];
const HEADS = ["echo", "printf", "cat", "grep", "wc", "head", "sort", "ls", "sed -n", "git log", "git diff", "true", "test", "pwd"];
const OPS = [" | ", " && ", " || ", " ; ", "\n"];
const REDIR = ["", "", "", " 2>/dev/null", " > out.txt", " >> out.txt", " < src/a.ts", " 2>&1"];
function gen(r: () => number): string {
  const nCmd = 1 + Math.floor(r() * 3);
  let s = "";
  for (let k = 0; k < nCmd; k++) {
    const nArg = Math.floor(r() * 4);
    let c = pick(r, HEADS);
    for (let a = 0; a < nArg; a++) c += " " + pick(r, WORDS);
    c += pick(r, REDIR);
    if (r() < 0.12) c += pick(r, [" <<'EOF'\nbody $x `y`\nEOF", " <<EOF\nplain body\nEOF", ' <<"EOF"\n$z\nEOF', " <<\\EOF\nx\nEOF", " <<-EOF\n\tbody\n\tEOF"]);
    s += (k ? pick(r, OPS) : "") + c;
  }
  return mutate(r, s);
}
describe("property: when the guard allows, its parse equals real bash", () => {
  it("random commands (seeded)", () => {
    const r = rng(42);
    const mismatches: string[] = [];
    let allowed = 0;
    for (let n = 0; n < 1500; n++) {
      const cmd = gen(r);
      const p = strictParse(cmd);
      if (!p.ok) continue;
      if (p.cmds.some((c: { words: { glob: boolean }[] }) => c.words.some((w) => w.glob))) continue;
      const guard = p.cmds.map((c: { words: { v: string }[] }) => c.words.map((w) => w.v));
      const seen = [...(bashWords(cmd, 0) ?? []), ...(bashWords(cmd, 1) ?? [])].map((w) => JSON.stringify(w));
      const want = new Set(guard.map((w: string[]) => JSON.stringify(w)));
      allowed++;
      for (const w of seen) if (!want.has(w)) mismatches.push(`${JSON.stringify(cmd)} bash=${w} guard=${JSON.stringify(guard)}`);
      for (const w of want) if (!seen.includes(w)) mismatches.push(`${JSON.stringify(cmd)} guard-only=${w}`);
    }
    expect(mismatches).toEqual([]);
    expect(allowed).toBeGreaterThan(60);
  }, 120_000);
  it("known desync shapes are rejected by the strict parser", () => {
    for (const cmd of ["cat <<\\EOF\nx\nEOF\necho hi", "echo $(id)", "echo `id`", "echo ${x}", "x=1 echo", "echo {a,b}", "echo ~", "(echo a)", "echo a &", "echo a |& cat", "echo <(id)", "a=$'x'"]) {
      expect(strictParse(cmd).ok, cmd).toBe(false);
    }
  });
});

describe("robustness: any input yields a decision without throwing", () => {
  it("random byte strings", () => {
    const r = rng(7);
    const chars = " \t\n'\"\\$`|&;<>(){}[]*?~#!=-_/.azAZ09é";
    for (let n = 0; n < 3000; n++) {
      let s = "";
      const len = Math.floor(r() * 40);
      for (let k = 0; k < len; k++) s += chars[Math.floor(r() * chars.length)];
      const d = decide(s, { cwd: work });
      expect([null, "allow", "ask", "deny"]).toContain(d.decision);
    }
  });
});
