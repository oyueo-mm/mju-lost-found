// 클라우드 관리 설정이 저장소 설정보다 느슨해지지 않는지, 문자열만 보고 막는 규칙이 다시 들어오지 않는지,
// 생성물(env-setup.sh)이 최신인지 검사한다. 실제 CLI 판정은 scripts/cloud/permissions/harness.mjs 가 잰다.
import { readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { describe, expect, it } from "vitest";

const read = (p: string) => JSON.parse(readFileSync(p, "utf8"));
const repoSettings = read(".claude/settings.json");
const repo = repoSettings.permissions;
const managed = read("scripts/cloud/managed/managed-settings.json");
// 소유자 Windows PC용 관리 설정(scripts/cloud/windows/install-managed.ps1 이 설치). 클라우드 규칙 + PowerShell·Windows 인증 저장소.
const win = read("scripts/cloud/windows/managed-settings.windows.json");
// 정책 파일 자체를 지키는 규칙. 클라우드에만 있고, 경로 문자열로 막는 유일한 예외다(읽기는 Read 도구로 가능).
const EXTRA_DENY = ["Edit(//etc/claude-code/**)", "Edit(//opt/mju/**)", "Bash(*/etc/claude-code*)", "Bash(*/opt/mju*)"];
const hookCommands = (s: { hooks: Record<string, { hooks: { command: string }[] }[]> }, event: string) =>
  (s.hooks[event] ?? []).flatMap((h) => h.hooks.map((x) => x.command));

describe("managed settings", () => {
  it("allow and ask are exactly the repo rules", () => {
    expect(managed.permissions.allow).toEqual(repo.allow);
    expect(managed.permissions.ask).toEqual(repo.ask);
  });
  it("deny is the repo deny plus the pinned extras", () => {
    expect(managed.permissions.deny).toEqual([...repo.deny, ...EXTRA_DENY]);
  });
  it("only the shared scratch and project folders are added as working directories", () => {
    expect(managed.permissions.additionalDirectories).toEqual(["/home/user", "/tmp", "/mnt/project-files"]);
    expect(repo.additionalDirectories).toBeUndefined();
  });
  it("no shell allow rule: Bash commands are allowed only by the guard's strict allowlist", () => {
    // 허용 규칙 `Bash(명령 *)`은 모든 옵션을 허용하므로(sed e·sort --compress-program·git --upload-pack 등) 쓰지 않는다.
    for (const r of [...managed.permissions.allow, ...repo.allow]) expect(r, r).not.toMatch(/^Bash/);
  });
  it("shell or Write edits of env files need a person", () => {
    expect(managed.permissions.ask).toContain("Edit(**/.env*)");
  });
  it("no rule is both allowed and denied/asked, and no broad or interpreter-wide shell allow", () => {
    const blocked = new Set([...managed.permissions.deny, ...managed.permissions.ask]);
    for (const r of managed.permissions.allow) {
      expect(blocked.has(r), r).toBe(false);
      expect(r).not.toMatch(/^Bash\(\*|^Bash$|gh api|vercel|deploy|--force|^Bash\((node|bash|sh|python3?|npx|npm run|env|eval) \*\)$/);
    }
  });
  it("deny and ask rules are anchored at the command, not at a word anywhere in it", () => {
    // `Bash(*deploy-production*)` 처럼 앞이 *인 규칙은 `cat deploy-production.yml` 같은 읽기까지 막는다(2026-12-08 실측).
    for (const r of [...managed.permissions.deny, ...managed.permissions.ask]) {
      if (EXTRA_DENY.includes(r)) continue;
      expect(r, r).not.toMatch(/^Bash\(\*/);
    }
    // 저장소 이름(mju-lost-found)의 "-f"에 걸리던 규칙이 돌아오지 않게
    for (const r of managed.permissions.ask) expect(r, r).not.toMatch(/^Bash\(gh api \*-[fF]\*\)$/);
  });
  it("hooks only run the pinned scripts, never repo files", () => {
    expect(hookCommands(managed, "SessionStart")).toEqual(["bash /opt/mju/session-init.sh"]);
    expect(hookCommands(managed, "PreToolUse")).toEqual(["node /opt/mju/permission-guard.mjs"]);
    expect(managed.hooks.PreToolUse[0].matcher).toBe("Bash|PowerShell");
  });
  it("the Windows managed settings pin the same rules and the guard outside the repo", () => {
    expect(win.permissions.allow).toEqual(managed.permissions.allow.filter((r: string) => !r.startsWith("Edit(//")));
    expect(win.permissions.ask.slice(0, managed.permissions.ask.length)).toEqual(managed.permissions.ask);
    expect(win.permissions.ask.slice(managed.permissions.ask.length).every((r: string) => r.startsWith("PowerShell("))).toBe(true);
    for (const r of repo.deny) expect(win.permissions.deny, r).toContain(r);
    expect(win.permissions.deny).toEqual(expect.arrayContaining(["Edit(//c/Program Files/ClaudeCode/**)", "PowerShell(*ClaudeCode*)"]));
    expect(win.permissions.allow.some((r: string) => /^(Bash|PowerShell)\(/.test(r))).toBe(false);
    expect(win.permissions.disableBypassPermissionsMode).toBe("disable");
    expect(win.allowManagedHooksOnly).toBe(true);
    expect(win.allowManagedPermissionRulesOnly).toBe(true);
    expect(win.hooks.PreToolUse).toHaveLength(1);
    expect(win.hooks.PreToolUse[0].matcher).toBe("Bash|PowerShell");
    expect(hookCommands(win, "PreToolUse")).toEqual(['node "C:/Program Files/ClaudeCode/mju/permission-guard.mjs"']);
  });
  it("the repo settings run the same guard from the checkout (local sessions)", () => {
    expect(hookCommands(repoSettings, "PreToolUse")).toEqual(['node "$CLAUDE_PROJECT_DIR/scripts/cloud/managed/permission-guard.mjs"']);
  });
  it("auto mode context keeps the defaults and names the owner-only actions", () => {
    expect(managed.autoMode.environment[0]).toBe("$defaults");
    expect(managed.autoMode.environment.join(" ")).toMatch(/production deployment or rollback/);
  });
  it("generated env-setup.sh is up to date", () => {
    execFileSync("node", ["scripts/cloud/build-env-setup.mjs", "--check"]);
  });
});
