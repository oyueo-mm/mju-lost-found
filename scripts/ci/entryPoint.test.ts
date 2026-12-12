// Direct-run checks of the repository's .mjs tools. `import.meta.url === \`file://${process.argv[1]}\`` never matches
// on Windows (file:///C:/… vs C:\…) nor for a path with spaces or Korean letters (percent-encoded in the URL), so the
// tool silently did nothing there: merge-watch.mjs exited 0 with no output on the owner's PC (2026-12-12).
// `import.meta.filename` is the same platform path form as process.argv[1].
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { describe, expect, it } from "vitest";

const roots = ["scripts", "src"];
function mjsFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = join(dir, e.name);
    if (e.isDirectory()) return e.name === "node_modules" || e.name === "generated" ? [] : mjsFiles(p);
    return e.name.endsWith(".mjs") ? [p] : [];
  });
}

describe("tool entry points", () => {
  it("no .mjs tool compares import.meta.url with a hand-built file:// URL", () => {
    const offenders = roots.flatMap(mjsFiles).filter((f) => /import\.meta\.url\s*===\s*`file:\/\/\$\{process\.argv\[1\]\}`/.test(readFileSync(f, "utf8")));
    expect(offenders).toEqual([]);
  });
  it("a tool run directly still runs its main part (pr-risk classifies a change list from stdin)", () => {
    const root = join(import.meta.dirname, "..", "..");
    const r = spawnSync(process.execPath, ["scripts/ci/pr-risk.mjs", "-"], { cwd: root, input: JSON.stringify([{ filename: "docs/ROADMAP.md" }]), encoding: "utf8", timeout: 30_000 });
    expect(r.status).toBe(0);
    expect(r.stdout).toMatch(/^risk=low$/m);
  });
});
