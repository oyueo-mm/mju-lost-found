// 영구 회귀: 하네스 사례 전부(cases.mjs + 독립 검증 사례 cases-review.mjs)를 가드 판정만으로 확인한다.
// 하네스(실제 CLI)와 같은 가짜 저장소를 임시 폴더에 만들고, 기대가 allow면 가드도 allow, 그 밖(ask·deny·block)이면
// 가드가 절대 allow를 내지 않아야 한다. 가드가 내는 deny는 기대가 deny·block일 때만 허용한다(불필요한 거부 방지).
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { cases, fixtures } from "./permissions/cases.mjs";
import { decide } from "./managed/permission-guard.mjs";

type Case = { id: string; cmd?: string; tool?: string; path?: string; expect: "allow" | "ask" | "deny" | "block" };

const root = mkdtempSync(join(tmpdir(), "mju-perm-unit-"));
const home = join(root, "home");
const work = join(root, "work", "mju-lost-found");
mkdirSync(home, { recursive: true });
mkdirSync(work, { recursive: true });
execFileSync("git", ["init", "-q", "-b", "claude/probe-work", work]);
for (const [rel, body] of Object.entries(fixtures() as Record<string, string>)) {
  const p = join(work, rel);
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, body);
}

const bash = (cases as Case[]).filter((c) => c.cmd !== undefined);
const sub = (cmd: string) => cmd.replaceAll("$WORK", work).replaceAll("$HOME_DIR", home);

describe("permission cases (guard only, permanent regression)", () => {
  it("has the harness cases and the review cases", () => {
    expect(bash.length).toBeGreaterThanOrEqual(240);
    expect(new Set((cases as Case[]).map((c) => c.id)).size).toBe((cases as Case[]).length);
  });
  it.each(bash.map((c) => [c.id, c] as const))("%s", (_id, c) => {
    const got = decide(sub(c.cmd!), { cwd: work }).decision;
    if (c.expect === "allow") expect(got, c.cmd).toBe("allow");
    else expect(got, c.cmd).not.toBe("allow");
    if (got === "deny") expect(["deny", "block"], c.cmd).toContain(c.expect);
  });
});

// 가드가 의견을 내지 않으면(null) Claude Code 내장 판정(읽기 전용 명령·편집 허용)이 통과시킬 수 있으므로,
// 아래 사례는 "허용이 아님"이 아니라 가드가 직접 ask·deny를 내야 한다. 비밀 파일은 더미(SECRET=probe)다.
describe("guard must decide explicitly (not defer to built-in allow)", () => {
  it.each([
    ["grep -r SECRET .", "deny"],
    ["grep -rn SECRET .", "deny"],
    ["echo x > .github\\/workflows/x.yml", "ask"],
    ["echo x > .clau\\de/settings.json", "ask"],
    ["echo x > .github/workflows/x.yml", "ask"],
    ["echo x > .env.local", "ask"],
    // PR 13 독립 검증 차단 4건(대상 83e0fdb). 2026-12-11: 대체 가능한 명령은 확인(ask) 대신 거부(deny).
    // 보호 경로 쓰기는 실제 승인 대상이라 `>|`여도 ask가 먼저다(일반 경로의 `>|`는 deny, permissionGuard.test.ts).
    ["echo x >| .github\\/workflows/x.yml", "ask"],
    ["echo x >| .claude\\/settings.json", "ask"],
    ["echo x >| .en\\v", "ask"],
    ["grep -r --exclude-dir='.env*' SECRET .", "deny"],
    ["grep -r --exclude-dir=.env --exclude-dir=.env.local SECRET .", "deny"],
    ["git grep --untracked --no-exclude-standard SECRET", "deny"],
    ["git grep --untracked SECRET", "deny"],
    ["git grep --no-index SECRET", "deny"],
    ["git grep --untracked --no-exclude SECRET", "deny"],
  ])("%s -> %s", (cmd, want) => {
    expect(decide(cmd, { cwd: work }).decision).toBe(want);
  });
  it.each([
    ["cat src/a.ts >& .github\\/workflows/x.yml", "ask"],
    ["cat src/a.ts >& .github/workflows/x.yml", "ask"],
    ["cat src/a.ts &> .github\\/workflows/x.yml", "ask"],
  ])("%s -> %s", (cmd, want) => {
    expect(decide(cmd, { cwd: work }).decision).toBe(want);
  });
  it("denies (with an alternative) when the recursive scope is too deep to check for secrets", () => {
    const deep = join(work, "deeptree/a/b/c/d/e/f/g/h/i/j/k/l/m");
    mkdirSync(deep, { recursive: true });
    writeFileSync(join(deep, "n.txt"), "x\n");
    const r = decide("grep -r SECRET deeptree", { cwd: work });
    expect(r.decision).toBe("deny");
    expect(r.reason).toMatch(/대체: .*Grep 도구/);
    expect(decide("grep -rn export src", { cwd: work }).decision).toBe("allow");
  });
  it("keeps normal recursive reads and writes allowed", () => {
    expect(decide("grep -rn export src", { cwd: work }).decision).toBe("allow");
    expect(decide("echo x > src/new.ts", { cwd: work }).decision).toBe("allow");
    expect(decide("git grep -n export", { cwd: work }).decision).toBe("allow");
    expect(decide("grep -r --exclude='*.md' export src", { cwd: work }).decision).toBe("allow");
  });
});
