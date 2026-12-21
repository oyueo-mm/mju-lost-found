// 클라우드 관리 설정이 저장소 설정보다 느슨해지지 않는지, 문자열만 보고 막는 규칙이 다시 들어오지 않는지,
// 생성물(env-setup.sh)이 최신인지 검사한다. 실제 CLI 판정은 scripts/cloud/permissions/harness.mjs 가 잰다.
import { readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { describe, expect, it } from "vitest";
import { HOLD_SECONDS } from "./managed/permission-guard.mjs";

const read = (p: string) => JSON.parse(readFileSync(p, "utf8"));
const repoSettings = read(".claude/settings.json");
const repo = repoSettings.permissions;
const managed = read("scripts/cloud/managed/managed-settings.json");
// 소유자 Windows PC용 관리 설정(scripts/cloud/windows/install-managed.ps1 이 설치). 가드 훅 등록만(프로젝트 범위는 가드가 판단).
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
  // 2026-12-16 감사 기록: 판정(PreToolUse)·실행 결과(PostToolUse·PostToolUseFailure)·사람 확인 창(PermissionRequest)·
  // auto 분류기 거부(PermissionDenied)를 같은 고정 가드가 기록한다. 가드는 PreToolUse 밖의 이벤트에는 아무것도 출력하지 않는다.
  // 예외 하나: 클라우드 설치본은 답이 없는 확인 창을 HOLD_SECONDS 뒤 거부로만 끝낸다(permissionGuard.test.ts).
  it("audit hooks run the same pinned guard for results, prompts and classifier denials", () => {
    expect(Object.keys(managed.hooks).sort()).toEqual(["PermissionDenied", "PermissionRequest", "PostToolUse", "PostToolUseFailure", "PreToolUse", "SessionStart"]);
    for (const ev of ["PostToolUse", "PostToolUseFailure", "PermissionRequest", "PermissionDenied"]) {
      expect(hookCommands(managed, ev), ev).toEqual(["node /opt/mju/permission-guard.mjs"]);
      expect(managed.hooks[ev]).toHaveLength(1);
    }
    expect(managed.hooks.PostToolUse[0].matcher).toBe("Bash|PowerShell");
    expect(managed.hooks.PermissionRequest[0].matcher).toBe("*");
    // 자동 보류(PERMISSIONS.md 12장): 훅이 답하기 전에 시간 초과로 끝나면 다시 무한 대기가 된다
    expect(managed.hooks.PermissionRequest[0].hooks[0].timeout).toBeGreaterThanOrEqual(HOLD_SECONDS + 30);
  });
  it("the Windows managed settings only register the pinned guard (no machine-wide rules that would reach other projects)", () => {
    // PC 전체에 적용되는 관리 설정에는 규칙·플래그를 두지 않는다. MJU 규칙은 저장소 .claude/settings.json(프로젝트 범위)에 있고,
    // 가드는 설치 폴더의 projects.json에 등록된 MJU 저장소 세션에서만 판정한다(다른 프로젝트에는 판정 없음).
    expect(Object.keys(win)).toEqual(["hooks"]);
    expect(Object.keys(win.hooks)).toEqual(["PreToolUse", "PostToolUse", "PostToolUseFailure", "PermissionRequest", "PermissionDenied", "SessionStart"]);
    // 세션 시작 브리핑(2026-12-16): 정책 불일치일 때만 진단 문구를 낸다(판정 없음)
    expect(win.hooks.SessionStart[0].matcher).toBe("startup|resume");
    expect(win.hooks.PreToolUse).toHaveLength(1);
    expect(win.hooks.PreToolUse[0].matcher).toBe("Bash|PowerShell|Edit|Write|MultiEdit|NotebookEdit|Read|Grep|Glob");
    // 감사 훅도 같은 설치 가드만 실행한다(가드는 등록 프로젝트 밖에서는 기록하지 않고, PreToolUse 밖에서는 출력하지 않는다).
    for (const ev of Object.keys(win.hooks)) {
      expect(win.hooks[ev], ev).toHaveLength(1);
      expect(hookCommands(win, ev), ev).toEqual(['node "C:/Program Files/ClaudeCode/mju/permission-guard.mjs"']);
    }
  });
  // PR #42 재검증 차단 1(2026-12-13): 같은 이벤트의 훅은 동시에 돌아, 작업 트리 가드를 실행하는 저장소 훅은 실행 중에
  // 자기 파일을 되돌려 설치된 가드의 변조 감지를 피할 수 있었다. 가드는 관리 설정(클라우드 /opt/mju, PC 관리 폴더)에서만 실행한다.
  it("the repo settings do not run working-tree code as a PreToolUse hook", () => {
    expect(hookCommands(repoSettings, "PreToolUse")).toEqual([]);
  });
  it("auto mode context keeps the defaults and names the owner-only actions", () => {
    expect(managed.autoMode.environment[0]).toBe("$defaults");
    expect(managed.autoMode.environment.join(" ")).toMatch(/production deployment or rollback/);
  });
  // 2026-12-16 소유자 지시: auto 분류기(Operation 모델)는 일상 작업을 자율 처리하되 소유자 경계는 유지한다.
  // 기본 규칙($defaults)을 버리지 않고 더하기만 하며, 허용 규칙이 Production·운영 DB·비밀값으로 넓어지지 않게 고정한다.
  it("auto mode rules add to the defaults: routine work allowed, owner boundaries kept", () => {
    const { allow, soft_deny: soft, hard_deny: hard } = managed.autoMode;
    expect(allow[0]).toBe("$defaults");
    expect(soft[0]).toBe("$defaults");
    if (hard) expect(hard[0]).toBe("$defaults");
    const allowText = allow.slice(1).join(" ");
    expect(allowText).toMatch(/claude\/\*/);
    expect(allowText).toMatch(/does not extend to production/);
    expect(allowText).not.toMatch(/deploy-production|rollback-production|--prod|secret|ruleset|merge the pull|approve/i);
    const softText = soft.slice(1).join(" ");
    for (const w of [/production deployment/, /remote database/, /secrets or credentials/, /rulesets/, /merging or approving pull requests/, /force pushes/, /incurs cost/, /irreversible deletion/, /audit log/]) expect(softText).toMatch(w);
    expect(managed.autoMode.environment.join(" ")).toMatch(/cannot be overridden by this classifier/);
  });
  it("generated env-setup.sh is up to date", () => {
    execFileSync("node", ["scripts/cloud/build-env-setup.mjs", "--check"]);
  });
});
