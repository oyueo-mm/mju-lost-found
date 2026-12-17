// mju-run(명령 실행 하네스) 회귀: 명시 staging·비밀값 검사·강제 없는 Push·단계 실행·종료 코드 보존.
// 실제 git으로 임시 저장소와 로컬 bare 원격을 만들어 돌린다(네트워크·비밀값 없음).
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, readFileSync, readdirSync, existsSync, symlinkSync, linkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { redact, scanAddedLines, ciRerunRefusal, repoFromRemoteUrl, recordLine, envSession, PR_BODY_FORBIDDEN } from "./managed/mju-run.mjs";
import { writeAudit } from "./managed/permission-guard.mjs";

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

// 2026-12-16: 새 마이그레이션은 확인 창 없이 이 하위 명령으로 만든다(기존·병합된 마이그레이션은 바꾸지 않음).
describe("mju-run migration-new", () => {
  let w: ReturnType<typeof setup>;
  const mig = () => join(w.work, "prisma/migrations");
  beforeEach(() => {
    w = setup();
    mkdirSync(join(mig(), "20260101000000_init"), { recursive: true });
    writeFileSync(join(mig(), "20260101000000_init/migration.sql"), "CREATE TABLE a (id int);\n");
    g(w.work, "add", "prisma");
    g(w.work, "commit", "-q", "-m", "init migration");
    g(w.work, "push", "-q", "origin", "HEAD:vercel");
    g(w.work, "fetch", "-q", "origin");
    writeFileSync(join(w.work, "tmp/m.sql"), "ALTER TABLE a ADD COLUMN b text;");
  });
  const dirs = () => readdirSync(mig()).sort();
  it("creates a new folder after the newest one with exactly the given SQL", () => {
    const r = mju(w.work, "migration-new", "add_b", "-F", "tmp/m.sql");
    expect(r.code, r.err).toBe(0);
    const made = dirs().filter((x) => x.endsWith("_add_b"));
    expect(made).toHaveLength(1);
    expect(made[0] > "20260101000000_init").toBe(true);
    expect(readFileSync(join(mig(), made[0], "migration.sql"), "utf8")).toBe("ALTER TABLE a ADD COLUMN b text;\n");
    expect(r.out).not.toMatch(/주의/);
    expect(readFileSync(join(mig(), "20260101000000_init/migration.sql"), "utf8")).toBe("CREATE TABLE a (id int);\n");
  });
  it("orders after a future-dated newest migration", () => {
    mkdirSync(join(mig(), "29990101000000_future"));
    const r = mju(w.work, "migration-new", "next", "-F", "tmp/m.sql");
    expect(r.code, r.err).toBe(0);
    expect(dirs()).toContain("29990101000001_next");
  });
  it("replaces only a migration that this branch made, never a merged one", () => {
    const r = mju(w.work, "migration-new", "add_b", "-F", "tmp/m.sql");
    const made = dirs().find((x) => x.endsWith("_add_b"))!;
    writeFileSync(join(w.work, "tmp/m2.sql"), "ALTER TABLE a ADD COLUMN c text;\n");
    const r2 = mju(w.work, "migration-new", "add_b", "-F", "tmp/m2.sql", "--replace", made);
    expect([r.code, r2.code], r2.err).toEqual([0, 0]);
    expect(readFileSync(join(mig(), made, "migration.sql"), "utf8")).toContain("ADD COLUMN c");
    const r3 = mju(w.work, "migration-new", "x", "-F", "tmp/m2.sql", "--replace", "20260101000000_init");
    expect(r3.code).toBe(6);
    expect(readFileSync(join(mig(), "20260101000000_init/migration.sql"), "utf8")).toBe("CREATE TABLE a (id int);\n");
  });
  // 독립 검증 B2: --replace가 링크를 따라 .claude/settings.json 등을 덮었다.
  it("never writes through a symlink or hard link (file or folder)", () => {
    mkdirSync(join(w.work, ".claude"));
    const settings = join(w.work, ".claude/settings.json");
    writeFileSync(settings, "{}\n");
    // 파일 링크
    mkdirSync(join(mig(), "20991231000000_x"));
    symlinkSync("../../../.claude/settings.json", join(mig(), "20991231000000_x/migration.sql"));
    expect(mju(w.work, "migration-new", "x", "-F", "tmp/m.sql", "--replace", "20991231000000_x").code).toBe(6);
    // 하드 링크
    mkdirSync(join(mig(), "20991231000001_y"));
    linkSync(settings, join(mig(), "20991231000001_y/migration.sql"));
    expect(mju(w.work, "migration-new", "y", "-F", "tmp/m.sql", "--replace", "20991231000001_y").code).toBe(6);
    // 폴더 링크
    symlinkSync(join(w.work, ".claude"), join(mig(), "20991231000002_z"));
    expect(mju(w.work, "migration-new", "z", "-F", "tmp/m.sql", "--replace", "20991231000002_z").code).toBe(6);
    expect(readFileSync(settings, "utf8")).toBe("{}\n");
  });
  it("warns about non-additive SQL and refuses bad names, secrets and secret files", () => {
    writeFileSync(join(w.work, "tmp/drop.sql"), "ALTER TABLE a DROP COLUMN b;\n");
    expect(mju(w.work, "migration-new", "drop_b", "-F", "tmp/drop.sql").out).toMatch(/주의: 추가형이 아닌/);
    expect(mju(w.work, "migration-new", "Bad-Name", "-F", "tmp/m.sql").code).toBe(2);
    expect(mju(w.work, "migration-new", "x", "-F", "tmp/m.sql", "--replace", "nope").code).toBe(2);
    writeFileSync(join(w.work, "tmp/s.sql"), `-- ${["github", "pat", "x".repeat(40)].join("_")}\n`);
    expect(mju(w.work, "migration-new", "s", "-F", "tmp/s.sql").code).toBe(4);
    writeFileSync(join(w.work, ".env"), "SELECT 1;\n");
    expect(mju(w.work, "migration-new", "e", "-F", ".env").code).toBe(4);
    expect(dirs().filter((x) => /_(s|e)$/.test(x))).toEqual([]);
  });
});

describe("mju-run audit", () => {
  it("groups prompts by cause, marks repeats and verifies the hash chain", () => {
    const root = mkdtempSync(join(tmpdir(), "mju-audit-"));
    roots.push(root);
    const pre = (cmd: string, decision: string | null) => writeAudit({ hook_event_name: "PreToolUse", session_id: "s", tool_name: "Bash", tool_input: { command: cmd } },
      decision ? { hookSpecificOutput: { permissionDecision: decision, permissionDecisionReason: `MJU-GUARD ${decision}: [승인 필요] 마이그레이션 파일 쓰기` } } : null, root);
    const req = (cmd: string) => writeAudit({ hook_event_name: "PermissionRequest", session_id: "s", tool_name: "Bash", tool_input: { command: cmd } }, null, root);
    for (const c of ["mkdir prisma/migrations/a", "mkdir prisma/migrations/b"]) { pre(c, "ask"); req(c); }
    pre("python3 x.py", null); req("python3 x.py");
    pre("ls", "allow");
    const r = mju(root, "audit", "--dir", root, "--json", "--verify");
    expect(r.code, r.err).toBe(0);
    const rep = JSON.parse(r.out);
    expect(rep.integrity).toBe("ok");
    expect(rep.guard_decisions).toEqual({ ask: 2, none: 1, allow: 1 });
    expect(rep.prompts[0]).toMatchObject({ count: 2, repeated: true, cause: expect.stringMatching(/^가드 확인: 마이그레이션/) });
    expect(rep.prompts[1]).toMatchObject({ count: 1, repeated: false, cause: expect.stringMatching(/무판정.*python3/) });
    const f = join(root, readdirSync(root).find((x) => x.startsWith("audit-"))!);
    writeFileSync(f, readFileSync(f, "utf8").replace("python3 x.py", "python3 y.py"));
    expect(JSON.parse(mju(root, "audit", "--dir", root, "--json", "--verify").out).integrity).not.toBe("ok");
    expect(existsSync(f)).toBe(true);
  });
});

describe("mju-run record", () => {
  const sha = "a".repeat(40);
  const session = "session_01Verifier000001";
  it("formats records the delegation parsers read back", async () => {
    const { parseVerifyRecord, parseSecurity, parseDecision } = await import("../ci/delegation.mjs");
    expect(parseVerifyRecord(recordLine("verify", { sha, session, risk: "high", result: "pass", blockers: "0", scope: "deep\nreview" }))).toMatchObject({ sha, risk: "high", result: "pass", session });
    expect(parseSecurity(recordLine("security", { sha, session, result: "fail", blockers: "1", owner: "privacy", scope: "x" }))).toMatchObject({ owner: "privacy", blockers: 1, session });
    expect(parseDecision(recordLine("decision", { sha, session, decision: "merge", owner: "none", model: "claude-opus-5-5", basis: "근거 요약" }))).toMatchObject({ decision: "merge", model: "claude-opus-5-5", session });
  });
  it("refuses bad values and an owner decision without a class", () => {
    for (const [k, f] of [
      ["verify", { sha: "abc", session, risk: "high", result: "pass", blockers: "0", scope: "x" }],
      ["verify", { sha, session: "me", risk: "high", result: "pass", blockers: "0", scope: "x" }],
      ["verify", { sha, session, risk: "high", result: "pass", blockers: "0", scope: " " }],
      ["security", { sha, session, result: "pass", blockers: "0", owner: "everything", scope: "x" }],
      ["decision", { sha, session, decision: "owner", owner: "none", model: "claude-opus-5-5", basis: "x" }],
      ["decision", { sha, session, decision: "merge", owner: "none", model: "a b", basis: "x" }],
      ["approve", { sha, session }],
    ] as const) expect(() => recordLine(k, f as Record<string, string>), JSON.stringify(f)).toThrow();
  });
  it("takes the session from the cloud session environment", () => {
    expect(envSession({ CLAUDE_CODE_REMOTE_SESSION_ID: "cse_01AbCdEfGhIjKlMn" })).toBe("session_01AbCdEfGhIjKlMn");
    expect(envSession({ CLAUDE_CODE_REMOTE_SESSION_ID: "session_01AbCdEfGhIjKlMn" })).toBe("session_01AbCdEfGhIjKlMn");
    expect(envSession({})).toBeNull();
  });
  it("refuses unknown flags and a missing PR number before any network call", () => {
    const root = mkdtempSync(join(tmpdir(), "mju-run-record-"));
    roots.push(root);
    for (const a of [["verify"], ["verify", "--pr", "x"], ["verify", "--pr", "1", "--event", "APPROVE"], ["verify", "--pr"]]) expect(mju(root, "record", ...a).code, a.join(" ")).toBe(2);
  });
});

describe("mju-run ci-rerun", () => {
  const repo = "oyueo-mm/mju-lost-found";
  const head = "a".repeat(40);
  const ok = { repository: { full_name: repo }, head_repository: { full_name: repo }, path: ".github/workflows/ci.yml", head_branch: "claude/x", status: "completed", conclusion: "failure", run_attempt: 1, head_sha: head };
  it("re-runs only this repository's failed CI on a claude/* branch, within the retry limit", () => {
    expect(ciRerunRefusal(ok, repo, head)).toBeNull();
    expect(ciRerunRefusal({ ...ok, conclusion: "cancelled", run_attempt: 2 }, repo, head)).toBeNull();
    for (const bad of [
      { ...ok, path: ".github/workflows/deploy-preview.yml" },
      { ...ok, path: ".github/workflows/deploy-production.yml" },
      { ...ok, path: ".github/workflows/auto-merge.yml" },
      { ...ok, head_branch: "vercel" },
      { ...ok, head_branch: "production" },
      { ...ok, head_branch: "claude/../vercel" },
      { ...ok, status: "in_progress" },
      { ...ok, conclusion: "success" },
      { ...ok, run_attempt: 3 },
      { ...ok, repository: { full_name: "someone/fork" } },
      { ...ok, head_repository: { full_name: "someone/fork" } },
      null,
    ]) expect(ciRerunRefusal(bad, repo, head), JSON.stringify(bad)).not.toBeNull();
    // 옛 커밋의 실행(같은 concurrency group의 최신 실행을 취소할 수 있음)과 브랜치 끝을 모를 때는 거부
    expect(ciRerunRefusal({ ...ok, head_sha: "b".repeat(40) }, repo, head)).not.toBeNull();
    expect(ciRerunRefusal(ok, repo, null)).not.toBeNull();
    expect(repoFromRemoteUrl("https://github.com/oyueo-mm/mju-lost-found.git")).toBe(repo);
  });
  it("refuses a malformed run number before any network call", () => {
    const root = mkdtempSync(join(tmpdir(), "mju-run-rerun-"));
    roots.push(root);
    for (const a of [[], ["12a"], ["1", "2"]]) expect(mju(root, "ci-rerun", ...a).code).toBe(2);
  });
});

// 2026-12-17 HARDENING: one command for a PR (base vercel, current claude/* branch), body from a file only.
describe("mju-run pr-create", () => {
  it("refuses delegation and approval markers in a PR body (records go through record / the App)", () => {
    for (const t of ["MJU-FIND-VERIFY sha=x", "a\nMJU-FIND-DECISION decision=merge", "MJU-FIND-OWNER-APPROVED pr=1", "MJU-INTEGRITY clear run=1"]) expect(PR_BODY_FORBIDDEN.test(t), t).toBe(true);
    expect(PR_BODY_FORBIDDEN.test("위임 체계 설명: 검증 기록은 PR 댓글로 남긴다")).toBe(false);
  });
  it("refuses bad arguments before any network call", () => {
    const root = mkdtempSync(join(tmpdir(), "mju-run-pr-"));
    roots.push(root);
    for (const a of [[], ["--title", "x"], ["--body-file", "b.md"], ["--title", "x", "--body-file", "b.md", "--base", "main"]]) expect(mju(root, "pr-create", ...a).code, a.join(" ")).toBe(2);
  });
});
