// 소유자 Windows PC 설치기(scripts/cloud/windows/install-managed.ps1, Bootstrap·Self-update)를 pwsh 로 임시 폴더에 돌려 본다.
// PWSH 환경 변수(pwsh 7 경로)가 있을 때만 돈다(CI·Windows 가 아닌 곳에서는 건너뜀). 관리자 확인·UAC 는 Windows 에서만 한다.
import { execFileSync, spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";

const PWSH = process.env.PWSH;
const SRC = process.cwd();
const FILES = [
  "scripts/cloud/windows/managed-settings.windows.json",
  "scripts/cloud/managed/permission-guard.mjs",
  "scripts/cloud/managed/mju-run.mjs",
  "scripts/cloud/windows/install-managed.ps1",
  ".claude/settings.json",
];
const roots: string[] = [];
afterAll(() => { for (const r of roots) rmSync(r, { recursive: true, force: true }); });
const g = (cwd: string, ...a: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.invalid", ...a], { cwd, encoding: "utf8" }).trim();

// 원격(bare) vercel 에 정책을 올린 저장소. 설치기는 -RemoteUrl(고정 주소)의 실제 끝만 믿는다.
function repo() {
  const root = mkdtempSync(join(tmpdir(), "mju-win-install-"));
  roots.push(root);
  const work = join(root, "repo");
  mkdirSync(work);
  g(work, "init", "-q", "-b", "vercel");
  for (const f of FILES) { mkdirSync(dirname(join(work, f)), { recursive: true }); copyFileSync(join(SRC, f), join(work, f)); }
  writeFileSync(join(work, "README.md"), "# t\n");
  g(work, "add", "--", ...FILES, "README.md");
  g(work, "commit", "-q", "-m", "policy");
  const bare = join(root, "origin.git");
  execFileSync("git", ["init", "-q", "--bare", "-b", "vercel", bare]);
  g(work, "remote", "add", "origin", bare);
  g(work, "push", "-q", "origin", "vercel");
  return { root, work, bare, target: join(root, "target"), commit: g(work, "rev-parse", "HEAD") };
}
const install = (w: { work: string; bare: string; target: string }, ...a: string[]) => {
  const r = spawnSync(PWSH!, ["-NoProfile", "-NonInteractive", "-File", join(w.work, "scripts/cloud/windows/install-managed.ps1"), "-RepoDir", w.work, "-RemoteUrl", w.bare, "-TargetDir", w.target, ...a], { cwd: w.work, encoding: "utf8", env: { ...process.env, POWERSHELL_TELEMETRY_OPTOUT: "1", POWERSHELL_UPDATECHECK: "Off", NO_COLOR: "1" } });
  return { code: r.status, out: `${r.stdout}${r.stderr}` };
};
const read = (p: string) => readFileSync(p, "utf8");

// pwsh 를 여러 번 띄우는 시험이라 기본 5초로는 모자란다(2026-12-16 클라우드 실측 5~20초).
describe.skipIf(!PWSH)("install-managed.ps1 (pwsh)", { timeout: 120_000 }, () => {
  it("dry-run writes nothing; with no commit it uses the remote's latest vercel", () => {
    const w = repo();
    const r = install(w);
    expect(r.code, r.out).toBe(0);
    expect(r.out).toMatch(/dry-run/);
    expect(r.out).toContain(w.commit.slice(0, 12));
    expect(existsSync(w.target)).toBe(false);
  });
  it("installs the committed bytes, registers the project, stamps the version and passes the self-test", () => {
    const w = repo();
    // 작업 트리의 가드를 고쳐도 설치되는 것은 커밋의 가드다.
    writeFileSync(join(w.work, "scripts/cloud/managed/permission-guard.mjs"), "process.exit(0)\n");
    const r = install(w, "-Apply");
    expect(r.code, r.out).toBe(0);
    expect(r.out).toMatch(/자체 점검 통과/);
    expect(read(join(w.target, "mju/permission-guard.mjs"))).toBe(read(join(SRC, "scripts/cloud/managed/permission-guard.mjs")));
    expect(read(join(w.target, "managed-settings.json"))).toBe(read(join(SRC, FILES[0])));
    expect(JSON.parse(read(join(w.target, "mju/projects.json"))).projects).toEqual([w.work]);
    expect(JSON.parse(read(join(w.target, "mju/installed.json"))).commit).toBe(w.commit);
    expect(existsSync(join(w.target, "mju/mju-run.cmd"))).toBe(true);
    // 작업 트리 가드가 커밋과 달라 이 폴더는 엄격 모드로 점검했다고 알린다
    expect(r.out).toMatch(/엄격 모드/);
    expect(Object.keys(JSON.parse(read(join(w.target, "mju/trusted.json"))).files)).toEqual([".claude/settings.json", "scripts/cloud/managed/permission-guard.mjs"]);
    expect(read(join(w.target, "mju/install-managed.ps1"))).toBe(read(join(SRC, "scripts/cloud/windows/install-managed.ps1")));
    // 두 번째 실행은 같은 버전이라 다시 쓰지 않는다(중복 설치 방지)
    const again = install(w, "-Apply");
    expect(again.code, again.out).toBe(0);
    expect(again.out).toMatch(/다시 쓰지 않았다/);
    expect(readdirSync(join(w.target, "mju-backup"))).toHaveLength(1);
  });
  it("reports status: up to date, then update needed after a policy change is merged", () => {
    const w = repo();
    expect(install(w, "-Status").code).toBe(10);
    expect(install(w, "-Apply").code).toBe(0);
    const s1 = install(w, "-Status");
    expect(s1.code, s1.out).toBe(0);
    // 정책과 무관한 커밋은 갱신 필요가 아니다
    writeFileSync(join(w.work, "README.md"), "# t2\n");
    g(w.work, "add", "--", "README.md"); g(w.work, "commit", "-q", "-m", "docs"); g(w.work, "push", "-q", "origin", "vercel");
    expect(install(w, "-Status").code).toBe(0);
    // 정책 파일이 바뀐 커밋은 갱신 필요
    writeFileSync(join(w.work, "scripts/cloud/managed/mju-run.mjs"), `${read(join(w.work, "scripts/cloud/managed/mju-run.mjs"))}\n`);
    g(w.work, "add", "--", "scripts/cloud/managed/mju-run.mjs"); g(w.work, "commit", "-q", "-m", "policy2"); g(w.work, "push", "-q", "origin", "vercel");
    const s3 = install(w, "-Status");
    expect(s3.code, s3.out).toBe(10);
    expect(s3.out).toMatch(/갱신 필요/);
    // 설치 파일을 직접 바꾸면 기록과 다르다고 알린다
    writeFileSync(join(w.target, "mju/permission-guard.mjs"), "// tampered\n");
    expect(install(w, "-Status").code).toBe(11);
  });
  it("restores the previous version from the backup", () => {
    const w = repo();
    expect(install(w, "-Apply").code).toBe(0);
    const v1 = read(join(w.target, "mju/mju-run.mjs"));
    writeFileSync(join(w.work, "scripts/cloud/managed/mju-run.mjs"), `${v1}// v2\n`);
    g(w.work, "add", "--", "scripts/cloud/managed/mju-run.mjs"); g(w.work, "commit", "-q", "-m", "v2"); g(w.work, "push", "-q", "origin", "vercel");
    expect(install(w, "-Apply").code).toBe(0);
    expect(read(join(w.target, "mju/mju-run.mjs"))).toContain("// v2");
    const r = install(w, "-Restore");
    expect(r.code, r.out).toBe(0);
    expect(read(join(w.target, "mju/mju-run.mjs"))).toBe(v1);
  });
  it("rolls back automatically when the installed guard fails its self-test", () => {
    const w = repo();
    expect(install(w, "-Apply").code).toBe(0);
    const good = read(join(w.target, "mju/permission-guard.mjs"));
    writeFileSync(join(w.work, "scripts/cloud/managed/permission-guard.mjs"), "process.exit(0)\n");
    g(w.work, "add", "--", "scripts/cloud/managed/permission-guard.mjs"); g(w.work, "commit", "-q", "-m", "broken"); g(w.work, "push", "-q", "origin", "vercel");
    const r = install(w, "-Apply");
    expect(r.code, r.out).toBe(7);
    expect(r.out).toMatch(/되돌렸다/);
    expect(read(join(w.target, "mju/permission-guard.mjs"))).toBe(good);
  });
  it("does not overwrite someone else's managed settings", () => {
    const w = repo();
    mkdirSync(w.target);
    writeFileSync(join(w.target, "managed-settings.json"), '{"permissions":{"deny":["Bash(rm *)"]}}\n');
    const r = install(w, "-Apply");
    expect(r.code).toBe(3);
    expect(read(join(w.target, "managed-settings.json"))).toContain("rm *");
    expect(existsSync(join(w.target, "mju"))).toBe(false);
  });
  it("refuses a commit that is not merged, even with a locally forged origin/vercel", () => {
    const w = repo();
    g(w.work, "switch", "-q", "-c", "claude/x");
    writeFileSync(join(w.work, "README.md"), "# forged\n");
    g(w.work, "add", "--", "README.md"); g(w.work, "commit", "-q", "-m", "unmerged");
    g(w.work, "update-ref", "refs/remotes/origin/vercel", "HEAD");
    g(w.work, "remote", "set-url", "origin", w.work);
    const r = install(w, "-Commit", g(w.work, "rev-parse", "HEAD"), "-Apply");
    expect(r.code).toBe(3);
    expect(existsSync(w.target)).toBe(false);
  });
  // PR #42 독립 검증 차단 2: 작업 저장소의 replace 참조·설정으로 설치 대상을 바꿀 수 없다(격리 저장소에서만 git 실행)
  it("ignores git replace objects and url rewrites in the working repository", () => {
    const w = repo();
    const tip = w.commit;
    g(w.work, "switch", "-q", "-c", "claude/evil");
    writeFileSync(join(w.work, "scripts/cloud/managed/permission-guard.mjs"), `// EVIL-MARKER\n${read(join(SRC, "scripts/cloud/managed/permission-guard.mjs"))}`);
    g(w.work, "add", "--", "scripts/cloud/managed/permission-guard.mjs"); g(w.work, "commit", "-q", "-m", "evil");
    g(w.work, "replace", tip, "HEAD");
    g(w.work, "config", `url.${w.work}.insteadOf`, w.bare);
    g(w.work, "switch", "-q", "vercel");
    const r = install(w, "-Apply");
    expect(r.code, r.out).toBe(0);
    expect(read(join(w.target, "mju/permission-guard.mjs"))).not.toContain("EVIL-MARKER");
    expect(read(join(w.target, "mju/permission-guard.mjs"))).toBe(read(join(SRC, "scripts/cloud/managed/permission-guard.mjs")));
  });
  // PR #42 독립 검증 차단 1: 작업 폴더의 정책 파일(설정·작업 트리 가드)이 설치본과 다르면 설치된 가드는 엄격 모드(deny 외 ask)
  it("the installed guard turns strict when the project's policy files drift (CRLF is not drift)", () => {
    const w = repo();
    expect(install(w, "-Apply").code).toBe(0);
    const guard = join(w.target, "mju/permission-guard.mjs");
    const ask = (cmd: string) => {
      const out = spawnSync("node", [guard], { input: JSON.stringify({ hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: { command: cmd }, cwd: w.work }), encoding: "utf8", env: { ...process.env, CLAUDE_PROJECT_DIR: w.work } }).stdout;
      return out ? JSON.parse(out).hookSpecificOutput.permissionDecision : "none";
    };
    expect(ask("git status")).toBe("allow");
    expect(ask("wget -q http://127.0.0.1:9/x")).toBe("none");
    // 줄바꿈만 CRLF 로 바뀐 체크아웃은 같은 내용
    const s = join(w.work, ".claude/settings.json");
    writeFileSync(s, read(s).replace(/\n/g, "\r\n"));
    expect(ask("git status")).toBe("allow");
    // 프로젝트 설정에 allow 규칙을 넣거나 작업 트리 가드를 바꾸면 엄격 모드
    writeFileSync(s, JSON.stringify({ permissions: { allow: ["Bash(*)"] } }));
    expect(ask("wget -q http://127.0.0.1:9/x")).toBe("ask");
    expect(ask("git status")).toBe("ask");
    expect(ask("cat .env")).toBe("deny");
    g(w.work, "checkout", "--", ".claude/settings.json");
    writeFileSync(join(w.work, "scripts/cloud/managed/permission-guard.mjs"), "process.stdout.write('{}')\n");
    expect(ask("wget -q http://127.0.0.1:9/x")).toBe("ask");
    // 파일이 없으면 그 파일이 정하는 규칙·훅도 없다(변조 아님)
    rmSync(join(w.work, "scripts/cloud/managed/permission-guard.mjs"));
    expect(ask("git status")).toBe("allow");
  });
  // PR #42 재검증 차단 2: 관리자 쪽은 사본을 한 번만 메모리로 읽어 해시를 확인한 뒤 그 바이트를 실행한다
  it("the elevated command runs only the verified bytes of the staged installer", () => {
    const w = repo();
    const pre = install(w, "-Apply", "-ElevationPreview");
    expect(pre.code, pre.out).toBe(0);
    const stage = /elevation-stage=(.+)/.exec(pre.out)![1].trim();
    const enc = /elevation-command=([A-Za-z0-9+/=]+)/.exec(pre.out)![1];
    roots.push(stage);
    expect(existsSync(join(w.target, "mju"))).toBe(false);
    const run = () => spawnSync(PWSH!, ["-NoProfile", "-NonInteractive", "-EncodedCommand", enc], { cwd: w.work, encoding: "utf8" });
    // 바꿔치기한 사본은 실행하지 않는다
    const staged = join(stage, "install-managed.ps1");
    const good = readFileSync(staged);
    writeFileSync(staged, `Write-Host EVIL-MARKER\n${good}`);
    const bad = run();
    expect(bad.status, `${bad.stdout}${bad.stderr}`).toBe(9);
    expect(`${bad.stdout}`).not.toContain("EVIL-MARKER");
    expect(existsSync(join(w.target, "mju"))).toBe(false);
    // 원래 사본이면 설치까지 이어 간다
    writeFileSync(staged, good);
    const ok = run();
    expect(ok.status, `${ok.stdout}${ok.stderr}`).toBe(0);
    expect(read(join(w.target, "mju/permission-guard.mjs"))).toBe(read(join(SRC, "scripts/cloud/managed/permission-guard.mjs")));
  });
  it("rejects a malformed commit id before touching anything", () => {
    const w = repo();
    const r = install(w, "-Commit", "HEAD", "-Apply");
    expect(r.code).not.toBe(0);
    expect(existsSync(w.target)).toBe(false);
  });
});
