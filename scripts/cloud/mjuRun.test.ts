// mju-run(명령 실행 하네스) 회귀: 명시 staging·비밀값 검사·강제 없는 Push·단계 실행·종료 코드 보존.
// 실제 git으로 임시 저장소와 로컬 bare 원격을 만들어 돌린다(네트워크·비밀값 없음).
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { redact, scanAddedLines } from "./managed/mju-run.mjs";

const RUN = join(process.cwd(), "scripts/cloud/managed/mju-run.mjs");
const roots: string[] = [];
const g = (cwd: string, ...a: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.invalid", ...a], { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
const mju = (cwd: string, ...a: string[]) => {
  const r = spawnSync(process.execPath, [RUN, ...a], { cwd, encoding: "utf8", env: { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.invalid", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.invalid" } });
  return { code: r.status, out: r.stdout, err: r.stderr };
};
function setup(branch = "claude/test") {
  const root = mkdtempSync(join(tmpdir(), "mju-run-test-"));
  roots.push(root);
  const bare = join(root, "origin.git");
  const work = join(root, "work");
  execFileSync("git", ["init", "-q", "--bare", "-b", "vercel", bare]);
  execFileSync("git", ["init", "-q", "-b", "vercel", work]);
  writeFileSync(join(work, "a.txt"), "a\n");
  g(work, "add", "a.txt");
  g(work, "commit", "-q", "-m", "init");
  g(work, "remote", "add", "origin", bare);
  g(work, "push", "-q", "origin", "vercel");
  g(work, "switch", "-q", "-c", branch);
  mkdirSync(join(work, "tmp"), { recursive: true });
  writeFileSync(join(work, "tmp/msg.txt"), "test commit\n");
  return { root, bare, work };
}
afterAll(() => { for (const r of roots) rmSync(r, { recursive: true, force: true }); });

describe("mju-run commit", () => {
  let w: ReturnType<typeof setup>;
  beforeEach(() => { w = setup(); });
  it("stages exactly the listed files and commits", () => {
    writeFileSync(join(w.work, "a.txt"), "a2\n");
    writeFileSync(join(w.work, "b.txt"), "b\n");
    writeFileSync(join(w.work, "c.txt"), "untouched\n");
    const r = mju(w.work, "commit", "-F", "tmp/msg.txt", "--", "a.txt", "b.txt");
    expect(r.code, r.err).toBe(0);
    expect(r.out).toMatch(/commit [0-9a-f]{40}/);
    expect(g(w.work, "show", "--name-only", "--format=", "HEAD").split("\n").sort()).toEqual(["a.txt", "b.txt"]);
    expect(g(w.work, "status", "--porcelain")).toContain("?? c.txt");
  });
  it("stages a bracket-named file by its literal name and never the glob matches (Next dynamic routes)", () => {
    mkdirSync(join(w.work, "r/[id]"), { recursive: true });
    mkdirSync(join(w.work, "r/i"), { recursive: true });
    writeFileSync(join(w.work, "r/[id]/p.txt"), "route\n");
    writeFileSync(join(w.work, "r/i/p.txt"), "sibling\n");
    const r = mju(w.work, "commit", "-F", "tmp/msg.txt", "--", "r/[id]/p.txt");
    expect(r.code, r.err).toBe(0);
    expect(g(w.work, "show", "--name-only", "--format=", "HEAD")).toBe("r/[id]/p.txt");
    expect(g(w.work, "status", "--porcelain")).toContain("?? r/i/");
  });
  it("does not let a bracket pattern pick other files", () => {
    writeFileSync(join(w.work, "a.txt"), "a2\n");
    const head = g(w.work, "rev-parse", "HEAD");
    const r = mju(w.work, "commit", "-m", "x", "--", "[a-z].txt");
    expect(r.code).not.toBe(0);
    expect(g(w.work, "rev-parse", "HEAD")).toBe(head);
    expect(g(w.work, "diff", "--cached", "--name-only")).toBe("");
  });
  it("refuses broad staging arguments and folders", () => {
    expect(mju(w.work, "commit", "-m", "x", "--", ".").code).toBe(3);
    expect(mju(w.work, "commit", "-m", "x", "--", "-A").code).toBe(3);
    expect(mju(w.work, "commit", "-m", "x", "--", "tmp").code).toBe(3);
    expect(mju(w.work, "commit", "-m", "x", "--", ":!a.txt").code).toBe(3);
    expect(mju(w.work, "commit", "-m", "x", "--", "tmp/..").code).toBe(3);
  });
  it("never uses a secret or out-of-root file as the commit message (PR #40 검증 차단 1)", () => {
    writeFileSync(join(w.work, "a.txt"), "a3\n");
    writeFileSync(join(w.work, ".env"), "SECRET_VALUE=probe\n");
    writeFileSync(join(w.work, "tmp/.ENV."), "SECRET_VALUE=probe\n");
    for (const f of [".env", "tmp/.ENV.", "/etc/hostname", "/etc/passwd"]) {
      const r = mju(w.work, "commit", "-F", f, "--", "a.txt");
      expect([3, 4], `${f}: ${r.err}`).toContain(r.code);
      expect(r.out + r.err).not.toContain("SECRET_VALUE");
    }
    expect(g(w.work, "log", "--format=%B", "-1")).not.toContain("SECRET_VALUE");
    expect(g(w.work, "diff", "--cached", "--name-only")).toBe("");
  });
  it("refuses when other files are already staged", () => {
    writeFileSync(join(w.work, "b.txt"), "b\n");
    writeFileSync(join(w.work, "d.txt"), "d\n");
    g(w.work, "add", "d.txt");
    const r = mju(w.work, "commit", "-m", "x", "--", "b.txt");
    expect(r.code).toBe(3);
    expect(r.err).toContain("d.txt");
  });
  it("refuses .env files and secret-looking lines without printing the value", () => {
    writeFileSync(join(w.work, ".env.local"), "X=1\n");
    expect(mju(w.work, "commit", "-m", "x", "--", ".env.local").code).toBe(4);
    const fake = `ghp_${"A".repeat(36)}`;
    writeFileSync(join(w.work, "b.txt"), `token = "${fake}"\n`);
    const r = mju(w.work, "commit", "-m", "x", "--", "b.txt");
    expect(r.code).toBe(4);
    expect(r.err).toContain("b.txt:1 GitHub 토큰");
    expect(r.err + r.out).not.toContain(fake);
    expect(g(w.work, "diff", "--cached", "--name-only")).toBe("");
  });
  it("works only on claude/* branches", () => {
    g(w.work, "switch", "-q", "vercel");
    writeFileSync(join(w.work, "b.txt"), "b\n");
    expect(mju(w.work, "commit", "-m", "x", "--", "b.txt").code).toBe(3);
  });
});

describe("mju-run push", () => {
  it("pushes the current claude/* branch and verifies the remote SHA", () => {
    const w = setup("claude/p1");
    const r = mju(w.work, "push");
    expect(r.code, r.err).toBe(0);
    expect(g(w.work, "ls-remote", "origin", "refs/heads/claude/p1").split(/\s+/)[0]).toBe(g(w.work, "rev-parse", "HEAD"));
  });
  it("merges a remote that moved ahead instead of force-pushing", () => {
    const w = setup("claude/p2");
    expect(mju(w.work, "push").code).toBe(0);
    const other = join(w.root, "other");
    execFileSync("git", ["clone", "-q", "-b", "claude/p2", w.bare, other]);
    writeFileSync(join(other, "o.txt"), "o\n");
    g(other, "add", "o.txt"); g(other, "commit", "-q", "-m", "other"); g(other, "push", "-q", "origin", "claude/p2");
    writeFileSync(join(w.work, "l.txt"), "l\n");
    g(w.work, "add", "l.txt"); g(w.work, "commit", "-q", "-m", "local");
    const r = mju(w.work, "push");
    expect(r.code, r.err).toBe(0);
    expect(r.out).toContain("fetch + merge");
    expect(g(w.work, "log", "--format=%s", "-3")).toContain("other");
  });
  it("stops on a merge conflict and aborts the merge", () => {
    const w = setup("claude/p3");
    expect(mju(w.work, "push").code).toBe(0);
    const other = join(w.root, "other");
    execFileSync("git", ["clone", "-q", "-b", "claude/p3", w.bare, other]);
    writeFileSync(join(other, "a.txt"), "theirs\n");
    g(other, "commit", "-q", "-am", "theirs"); g(other, "push", "-q", "origin", "claude/p3");
    writeFileSync(join(w.work, "a.txt"), "mine\n");
    g(w.work, "commit", "-q", "-am", "mine");
    const r = mju(w.work, "push");
    expect(r.code).toBe(5);
    expect(g(w.work, "status", "--porcelain")).not.toMatch(/^(UU|AA|DU|UD) /m);
    expect(spawnSync("git", ["rev-parse", "-q", "--verify", "MERGE_HEAD"], { cwd: w.work }).status).not.toBe(0);
  });
  it("refuses other branches", () => {
    const w = setup("claude/p4");
    expect(mju(w.work, "push", "--branch", "claude/other").code).toBe(2);
    g(w.work, "switch", "-q", "vercel");
    expect(mju(w.work, "push").code).toBe(3);
  });
});

describe("mju-run steps", () => {
  it("runs allowed steps with foreach and preserves a failing exit code", () => {
    const w = setup();
    writeFileSync(join(w.work, "plan.json"), JSON.stringify({ steps: [
      { name: "count", run: ["wc", "-l", "{item}"], foreach: ["a.txt", "tmp/msg.txt"] },
      { name: "missing ref", run: ["git", "rev-parse", "--verify", "no-such-ref"] },
      { name: "never", run: ["git", "status"] },
    ] }));
    const r = mju(w.work, "steps", "plan.json");
    expect(r.out).toMatch(/\[1\/4\] count: 종료 0/);
    expect(r.out).toMatch(/\[2\/4\] count: 종료 0/);
    expect(r.out).not.toContain("never");
    expect(r.code).toBe(128);
  });
  it("rejects a plan with a step outside the allowlist before running anything", () => {
    const w = setup();
    writeFileSync(join(w.work, ".env"), "S=1\n");
    writeFileSync(join(w.work, "plan.json"), JSON.stringify({ steps: [{ run: ["git", "status"] }, { run: ["cat", ".env"] }] }));
    const r = mju(w.work, "steps", "plan.json");
    expect(r.code).toBe(6);
    expect(r.out).toBe("");
  });
  it("uses the fallback when a step keeps failing and verifies postconditions", () => {
    const w = setup();
    writeFileSync(join(w.work, "plan.json"), JSON.stringify({ steps: [
      { name: "fb", run: ["git", "rev-parse", "--verify", "nope"], retry: { times: 1, delay_ms: 0 }, fallback: ["git", "rev-parse", "HEAD"] },
      { name: "post", run: ["ls", "a.txt"], verify_exists: "nope.txt" },
    ] }));
    const r = mju(w.work, "steps", "plan.json");
    expect(r.err).toContain("재시도 1/1");
    expect(r.err).toContain("대체 명령");
    expect(r.code).toBe(7);
  });
});

describe("mju-run check and redaction", () => {
  it("classifies without running", () => {
    const w = setup();
    const r = mju(w.work, "check", "--", "git push -f origin claude/test");
    expect(JSON.parse(r.out).class).toBe("ASK");
    expect(JSON.parse(mju(w.work, "check", "--", "BR=claude/test; git push -u origin \"$BR\"").out)).toMatchObject({ class: "REWRITE", rewritten: 'git push -u origin "claude/test"' });
    expect(JSON.parse(mju(w.work, "check", "--ps", "--", "Get-Content .env").out).class).toBe("DENY");
  });
  it("redacts secret-shaped output and finds secrets in added lines", () => {
    const tok = `github_pat_${"x".repeat(50)}`;
    expect(redact(`a ${tok} b`)).toBe("a <REDACTED> b");
    // 가짜 값을 실행 중에 조립한다(소스 자체가 비밀값·개인정보 검사에 걸리지 않게).
    expect(redact(["postgres://u:pw123", "h/db"].join("@"))).toContain("<REDACTED>");
    const mail = ["someone", "gmail.com"].join("@");
    const phone = ["010", "1234", "5678"].join("-");
    const diff = `+++ b/f.ts\n@@ -0,0 +1,3 @@\n+const ok = 1;\n+const mail = "${mail}";\n+const phone = "${phone}";\n`;
    expect(scanAddedLines(diff).map((h) => `${h.line}:${h.kind}`)).toEqual(["2:이메일 주소", "3:휴대전화 번호"]);
    expect(scanAddedLines(`+++ b/t.ts\n@@ -0,0 +1 @@\n+const t = "user@example.com";\n`)).toEqual([]);
  });
  it("scans added lines that start with `++ ` (shown as `+++ ` inside a hunk) instead of treating them as file headers", () => {
    const mail = ["someone", "gmail.com"].join("@");
    const diff = `diff --git a/f.ts b/f.ts\n--- a/f.ts\n+++ b/f.ts\n@@ -0,0 +1,2 @@\n+ok\n+++ x = "${mail}"\ndiff --git a/g.ts b/g.ts\n--- a/g.ts\n+++ b/g.ts\n@@ -1 +1,2 @@\n+const y = 2;\n+++ z = "${mail}"\n`;
    expect(scanAddedLines(diff).map((h) => `${h.file}:${h.line}:${h.kind}`)).toEqual(["f.ts:2:이메일 주소", "g.ts:2:이메일 주소"]);
  });
  it("allows the three published policy addresses only in the exact policy archive file, and nothing else there", () => {
    const pub = ["mjusmartlostfound", "gmail.com"].join("@");
    const supabase = ["privacy", "supabase.io"].join("@");
    const vercel = ["privacy", "vercel.com"].join("@");
    const mkA = (file: string, body: string) => `+++ b/${file}\n@@ -0,0 +1 @@\n+${body}\n`;
    const kindsA = (d: string) => scanAddedLines(d).map((h) => h.kind);
    // the two processor contacts: allowed in that file, flagged anywhere else (and a swapped address is not allowed)
    expect(kindsA(mkA("src/lib/policy/archives/c8fc5cb.json", `${supabase} ${vercel} ${pub}`))).toEqual([]);
    expect(kindsA(mkA("src/lib/policy/archives/other.json", supabase))).toEqual(["이메일 주소"]);
    expect(kindsA(mkA("docs/x.md", vercel))).toEqual(["이메일 주소"]);
    expect(kindsA(mkA("src/lib/policy/archives/c8fc5cb.json", ["support", "vercel.com"].join("@")))).toEqual(["이메일 주소"]);
    expect(kindsA(mkA("src/lib/policy/archives/c8fc5cb.json", `${supabase}.evil.kr`))).toEqual(["이메일 주소"]);
    const other = ["someone", "gmail.com"].join("@");
    const phone = ["010", "1234", "5678"].join("-");
    const archive = "src/lib/policy/archives/c8fc5cb.json";
    const mk = (file: string, body: string) => `+++ b/${file}\n@@ -0,0 +1 @@\n+${body}\n`;
    const kinds = (d: string) => scanAddedLines(d).map((h) => h.kind);
    // exact path + exact public address: allowed (also inside href="mailto:...")
    expect(kinds(mk(archive, `<a href=\\"mailto:${pub}\\">${pub}</a>`))).toEqual([]);
    // same address anywhere else is still flagged
    expect(kinds(mk("src/lib/policy/archives/other.json", pub))).toEqual(["이메일 주소"]);
    expect(kinds(mk("src/lib/policy/archives/c8fc5cb.json.bak", pub))).toEqual(["이메일 주소"]);
    expect(kinds(mk("README.md", pub))).toEqual(["이메일 주소"]);
    // another address, a look-alike, or extra characters around it are flagged even in that file
    expect(kinds(mk(archive, other))).toEqual(["이메일 주소"]);
    expect(kinds(mk(archive, `x${pub}`))).toEqual(["이메일 주소"]);
    expect(kinds(mk(archive, `${pub}.evil.kr`))).toEqual(["이메일 주소"]);
    expect(kinds(mk(archive, `${pub} ${other}`))).toEqual(["이메일 주소"]);
    // other checks are not relaxed there
    expect(kinds(mk(archive, `${pub} ${phone}`))).toEqual(["휴대전화 번호"]);
    expect(kinds(mk(archive, `github_pat_${"x".repeat(50)}`))).toContain("GitHub 토큰");
  });
});
