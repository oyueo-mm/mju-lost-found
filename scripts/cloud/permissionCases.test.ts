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
