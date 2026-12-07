// 클라우드 관리 설정이 저장소 설정보다 느슨해지지 않는지, 생성물이 최신인지 검사한다.
import { readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { describe, expect, it } from "vitest";

const read = (p: string) => JSON.parse(readFileSync(p, "utf8"));
const repo = read(".claude/settings.json").permissions;
const managed = read("scripts/cloud/managed/managed-settings.json");
// 저장소의 루트 상대 규칙("Read(/.env)")은 관리 설정에서 어디서나 맞는 "Read(**/.env)"가 된다.
const norm = (r: string) => r.replace(/^(Read|Edit)\(\/(?!\/)/, "$1(**/");

describe("managed settings", () => {
  it("deny and ask are supersets of the repo rules", () => {
    for (const k of ["deny", "ask"] as const) {
      for (const r of repo[k]) expect(managed.permissions[k], r).toContain(norm(r));
    }
  });
  it("allow adds nothing beyond the repo allow list", () => {
    const repoAllow = new Set(repo.allow.map(norm));
    for (const r of managed.permissions.allow) expect(repoAllow.has(r), r).toBe(true);
  });
  it("no rule is both allowed and denied/asked, and no broad shell allow", () => {
    const blocked = new Set([...managed.permissions.deny, ...managed.permissions.ask]);
    for (const r of managed.permissions.allow) {
      expect(blocked.has(r), r).toBe(false);
      expect(r).not.toMatch(/^Bash\(\*\)$|^Bash$|gh api|vercel|deploy|--force/);
    }
  });
  it("hook only runs the pinned script, never repo files", () => {
    const cmds = managed.hooks.SessionStart.flatMap((h: { hooks: { command: string }[] }) => h.hooks.map((x) => x.command));
    expect(cmds).toEqual(["bash /opt/mju/session-init.sh"]);
  });
  it("generated env-setup.sh is up to date", () => {
    execFileSync("node", ["scripts/cloud/build-env-setup.mjs", "--check"]);
  });
});
