// 소유자 Windows PC 설치기(scripts/cloud/windows/install-managed.ps1)를 pwsh 로 임시 폴더에 설치해 본다.
// PWSH 환경 변수(pwsh 7 경로)가 있을 때만 돈다(CI·Windows 가 아닌 곳에서는 건너뜀). 관리자 확인은 Windows 에서만 한다.
import { execFileSync, spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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
  // 원격의 실제 vercel 끝으로 확인하므로 로컬 bare 원격을 둔다.
  const bare = join(root, "origin.git");
  execFileSync("git", ["init", "-q", "--bare", "-b", "vercel", bare]);
  g(work, "remote", "add", "origin", bare);
  g(work, "push", "-q", "origin", "vercel");
  return { root, work, commit: g(work, "rev-parse", "HEAD") };
}
const install = (work: string, ...a: string[]) => {
  const r = spawnSync(PWSH!, ["-NoProfile", "-NonInteractive", "-File", join(work, "scripts/cloud/windows/install-managed.ps1"), "-RepoDir", work, ...a], { cwd: work, encoding: "utf8", env: { ...process.env, POWERSHELL_TELEMETRY_OPTOUT: "1", POWERSHELL_UPDATECHECK: "Off", NO_COLOR: "1" } });
  return { code: r.status, out: `${r.stdout}${r.stderr}` };
};

describe.skipIf(!PWSH)("install-managed.ps1 (pwsh)", () => {
  it("dry-run writes nothing and prints the hashes", () => {
    const { root, work, commit } = repo();
    const target = join(root, "target");
    const r = install(work, "-Commit", commit, "-TargetDir", target);
    expect(r.code, r.out).toBe(0);
    expect(r.out).toMatch(/dry-run/);
    expect(existsSync(target)).toBe(false);
  });
  it("installs the committed bytes, backs up an old policy and passes the self-test", () => {
    const { root, work, commit } = repo();
    const target = join(root, "target");
    mkdirSync(target);
    writeFileSync(join(target, "managed-settings.json"), "{}\n");
    // 작업 트리의 가드를 고쳐도 설치되는 것은 커밋의 가드다.
    writeFileSync(join(work, "scripts/cloud/managed/permission-guard.mjs"), "process.exit(0)\n");
    const r = install(work, "-Commit", commit, "-TargetDir", target, "-Apply");
    expect(r.code, r.out).toBe(0);
    expect(r.out).toMatch(/자체 점검 통과/);
    expect(readFileSync(join(target, "mju/permission-guard.mjs"), "utf8")).toBe(readFileSync(join(SRC, "scripts/cloud/managed/permission-guard.mjs"), "utf8"));
    expect(readFileSync(join(target, "managed-settings.json"), "utf8")).toBe(readFileSync(join(SRC, FILES[0]), "utf8"));
    expect(existsSync(join(target, "mju/mju-run.cmd"))).toBe(true);
    expect(execFileSync("ls", [target], { encoding: "utf8" })).toMatch(/managed-settings\.json\.bak-\d{14}/);
  });
  it("refuses a commit that is not merged into origin/vercel", () => {
    const { root, work } = repo();
    g(work, "switch", "-q", "-c", "claude/x");
    writeFileSync(join(work, "README.md"), "# changed\n");
    g(work, "commit", "-q", "-am", "unmerged");
    const r = install(work, "-Commit", g(work, "rev-parse", "HEAD"), "-TargetDir", join(root, "target"), "-Apply");
    expect(r.code).toBe(3);
    expect(existsSync(join(root, "target"))).toBe(false);
  });
  it("ignores a locally forged origin/vercel and checks the remote's real tip", () => {
    const { root, work } = repo();
    g(work, "switch", "-q", "-c", "claude/x");
    writeFileSync(join(work, "README.md"), "# forged\n");
    g(work, "commit", "-q", "-am", "unmerged");
    g(work, "update-ref", "refs/remotes/origin/vercel", "HEAD");
    const r = install(work, "-Commit", g(work, "rev-parse", "HEAD"), "-TargetDir", join(root, "target"), "-Apply");
    expect(r.code).toBe(3);
    expect(existsSync(join(root, "target"))).toBe(false);
  });
  it("rejects a malformed commit id before touching anything", () => {
    const { root, work } = repo();
    const r = install(work, "-Commit", "HEAD", "-TargetDir", join(root, "target"), "-Apply");
    expect(r.code).not.toBe(0);
    expect(existsSync(join(root, "target"))).toBe(false);
  });
});
