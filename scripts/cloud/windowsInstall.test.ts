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

describe.skipIf(!PWSH)("install-managed.ps1 (pwsh)", () => {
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
  it("rejects a malformed commit id before touching anything", () => {
    const w = repo();
    const r = install(w, "-Commit", "HEAD", "-Apply");
    expect(r.code).not.toBe(0);
    expect(existsSync(w.target)).toBe(false);
  });
});
