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
import { decide } from "../cloud/managed/permission-guard.mjs";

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
