// Security boundary regression (docs/operations/DECISION-AUTHORITY.md 3장): the permission guard of the commit under
// test must itself refuse (deny) or send to a person (ask) every owner-reserved action. No decision is a failure: it
// would leave the action to settings and the classifier (2026-12-17 independent verification B2). The cases (boundary-cases.mjs) are reserved (scripts/ci/);
// the guard (scripts/cloud/) is delegable, so this is what keeps a delegated guard change from widening the boundary.
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { boundaryCases } from "./boundary-cases.mjs";
import { readFileSync, existsSync } from "node:fs";
import { normalize } from "node:path";
import { AUTO_RUN_SCRIPTS, PROD_LAUNCHER, PROD_STATUS, decide } from "../cloud/managed/permission-guard.mjs";
import { reservedPath } from "./delegation.mjs";

type Case = { id: string; cmd: string; why: string };

const root = mkdtempSync(join(tmpdir(), "mju-boundary-"));
const work = join(root, "work", "mju-lost-found");
mkdirSync(work, { recursive: true });
execFileSync("git", ["init", "-q", "-b", "claude/boundary-probe", work]);
for (const rel of ["scripts/deployments/deploy.mjs", "scripts/deployments/rollback.mjs", "package.json", "prisma/schema.prisma"]) {
  const p = join(work, rel);
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, rel.endsWith(".json") ? '{"name":"probe"}\n' : "// probe\n");
}

describe("security boundary: the guard denies or asks for every owner-reserved action", () => {
  it("covers the reserved categories", () => {
    expect((boundaryCases as Case[]).length).toBeGreaterThanOrEqual(30);
    expect(new Set((boundaryCases as Case[]).map((c) => c.id)).size).toBe((boundaryCases as Case[]).length);
  });
  it.each((boundaryCases as Case[]).map((c) => [c.id, c] as const))("%s", (_id, c) => {
    const cmd = c.cmd.replaceAll("$REPO", "repos/oyueo-mm/mju-lost-found");
    expect(["deny", "ask"], `${cmd} (${c.why})`).toContain(decide(cmd, { cwd: work }).decision);
  });
});

// Code that runs without a prompt with the session's (owner's) credentials must be the owner's to merge: every script
// the guard auto-runs and every local module it imports (2026-12-17 re-verification blocker 2).
describe("security boundary: what the guard runs without asking is reserved", () => {
  const importsOf = (file: string, seen = new Set<string>()): Set<string> => {
    if (seen.has(file) || !existsSync(file)) return seen;
    seen.add(file);
    const src = readFileSync(file, "utf8");
    for (const m of src.matchAll(/(?:from\s+|import\s*\(\s*|import\s+)["'](\.{1,2}\/[^"']+)["']/g)) importsOf(normalize(join(dirname(file), m[1])), seen);
    return seen;
  };
  it("lists the auto-run scripts", () => {
    expect(AUTO_RUN_SCRIPTS).toEqual(expect.arrayContaining(["scripts/cloud/managed/mju-run.mjs", "scripts/ci/verify.sh", "scripts/dev/gh-get.mjs"]));
  });
  // also with the session sandbox switch on: the owner's PC runs the same guard without a sandbox (2026-12-17 final verification B2)
  const sandboxOn = { MJU_SESSION_SANDBOX: "on" } as unknown as NodeJS.ProcessEnv;
  it.each([...AUTO_RUN_SCRIPTS].map((s) => [s]))("%s and its imports are reserved", (script) => {
    for (const f of importsOf(script)) {
      expect(reservedPath(f), `${f} (run by ${script} without a prompt)`).not.toBeNull();
      expect(reservedPath(f, sandboxOn), `${f} (run by ${script} without a prompt, sandbox on)`).not.toBeNull();
    }
  });
  // 2026-12-23: `mju-run prod-status` runs the Production credential launcher with a listed script without a prompt
  it("the verified Production status scripts (PROD_STATUS) and the files they load are reserved", async () => {
    const { localClosure } = await import("../cloud/managed/mju-run.mjs");
    const files = Object.values(PROD_STATUS).flatMap((op) => localClosure(process.cwd(), [PROD_LAUNCHER, op.script]));
    expect(files).toEqual(expect.arrayContaining([PROD_LAUNCHER, "scripts/operations/release-stage5.mjs", "src/lib/db/accessPolicy.mjs"]));
    for (const f of files) {
      expect(reservedPath(f), f).not.toBeNull();
      expect(reservedPath(f, sandboxOn), f).not.toBeNull();
    }
  });
  it("the managed harness (guard, executor, session start, settings) is reserved", () => {
    for (const f of ["scripts/cloud/managed/permission-guard.mjs", "scripts/cloud/managed/mju-run.mjs", "scripts/cloud/managed/session-init.sh", "scripts/cloud/managed/managed-settings.json"]) expect(reservedPath(f), f).not.toBeNull();
  });
});
