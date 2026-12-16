// Workflow invariants the trust model depends on (docs/CI_CD.md §3, docs/operations/AUTO-MERGE.md §4).
// Text checks on .github/workflows/*.yml: a change that breaks one of them must be a deliberate, reviewed change here.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const DIR = join(process.cwd(), ".github", "workflows");
const workflows = readdirSync(DIR).filter((f) => /\.ya?ml$/.test(f)).map((name) => ({ name, text: readFileSync(join(DIR, name), "utf8") }));
const code = (t: string) => t.split("\n").filter((l) => !/^\s*#/.test(l)).join("\n");

describe("workflow policy", () => {
  it.each(workflows)("$name: top-level permissions are explicit", ({ text }) => {
    expect(code(text)).toMatch(/^permissions:/m);
  });

  it.each(workflows)("$name: every external action is pinned to a commit SHA", ({ text }) => {
    const uses = [...code(text).matchAll(/^\s*(?:-\s*)?uses:\s*([^\s#]+)/gm)].map((m) => m[1]).filter((u) => !u.startsWith("./"));
    for (const u of uses) expect(u).toMatch(/@[0-9a-f]{40}$/);
  });

  it("pull_request_target only in merge-guard.yml", () => {
    const users = workflows.filter((w) => /pull_request_target/.test(code(w.text))).map((w) => w.name);
    expect(users).toEqual(["merge-guard.yml"]);
  });

  it("merge-guard.yml never runs PR code and uses no secrets", () => {
    const t = code(workflows.find((w) => w.name === "merge-guard.yml")!.text);
    expect(t).not.toMatch(/pull_request\.head\.(sha|ref)|refs\/pull\//);
    expect(t).not.toMatch(/ref:\s*\$\{\{/);
    expect(t).not.toMatch(/secrets\./);
    expect(t).not.toMatch(/npm (ci|install)|verify\.sh/);
    expect(t).toMatch(/persist-credentials:\s*false/);
  });

  it("writing automation is dormant behind repository variables", () => {
    const need: Record<string, string> = { "merge-guard.yml": "MJU_MERGE_GUARD", "dependabot-cleanup.yml": "MJU_DEPENDABOT_CLEANUP", "deploy-preview.yml": "MJU_AUTO_PREVIEW" };
    for (const [name, v] of Object.entries(need)) expect(code(workflows.find((w) => w.name === name)!.text)).toContain(`vars.${v}`);
  });

  it("automatic Preview keeps the environment approval and the secret-free gate", () => {
    const t = code(workflows.find((w) => w.name === "deploy-preview.yml")!.text);
    expect(t).toMatch(/environment:\s*preview/);
    expect(t).toMatch(/trusted-commit\.sh/);
    expect(t).toMatch(/workflow_run\.event == 'push'/);
    expect(t).not.toMatch(/pull_request/);
  });

  it("deploy-preview: a manual run (or re-run) only by the repository owner", () => {
    const t = code(workflows.find((w) => w.name === "deploy-preview.yml")!.text);
    expect(t).toContain("github.event_name == 'workflow_dispatch' && github.triggering_actor == github.repository_owner");
    expect(t).not.toMatch(/\(github\.event_name == 'workflow_dispatch' \|\|/);
  });

  it("deploy-preview: the token job re-checks the actor (a job-only re-run skips the gate)", () => {
    const t = code(workflows.find((w) => w.name === "deploy-preview.yml")!.text);
    const deploy = t.slice(t.indexOf("\n  deploy:"));
    const cond = /\n    if: >-\n((?:      .*\n)+)/.exec(deploy)![1].replace(/\s+/g, " ").trim();
    expect(cond).toBe("needs.gate.outputs.deploy == 'true' && (github.triggering_actor == github.repository_owner || (github.event_name == 'workflow_run' && github.run_attempt == 1))");
  });

  it("no workflow turns auto-merge on or merges", () => {
    for (const w of workflows) expect(code(w.text)).not.toMatch(/enablePullRequestAutoMerge|merge-watch\.mjs (enable|drain)|pulls\/[^\s]*\/merge(\s|$)/);
  });

  it("merge-guard: one cancel-in-progress group per PR for all events, owner comments only, vercel PRs only", () => {
    const t = code(workflows.find((w) => w.name === "merge-guard.yml")!.text);
    const group = /group:\s*(.+)/.exec(t)![1];
    for (const k of ["github.event.pull_request.number", "github.event.issue.number", "github.event.workflow_run.pull_requests[0].number"]) expect(group).toContain(k);
    expect(t).toMatch(/cancel-in-progress:\s*true/);
    expect(t).toMatch(/author_association == 'OWNER'/);
    expect(t).toMatch(/pull_request_target:\s*\n\s*types:[^\n]*\n\s*branches:\s*\[vercel\]/);
    expect(t).toMatch(/workflows:\s*\[CI\]/);
  });

  it("merge-guard: the schedule only re-checks stalled auto-merge (no other mode, no merge)", () => {
    const t = code(workflows.find((w) => w.name === "merge-guard.yml")!.text);
    expect(t).toMatch(/schedule:\s*\n\s*- cron:/);
    const run = t.slice(t.indexOf('if [ "$EVENT" = "schedule" ]'));
    expect(run.split("\n")[1].trim()).toBe("node scripts/ci/merge-guard.mjs --stalled --apply");
  });

  it("only the three automation scripts import the write helpers", () => {
    const dir = join(process.cwd(), "scripts", "ci");
    const users = readdirSync(dir).filter((f) => /\.mjs$/.test(f) && f !== "github-write.mjs" && /github-write\.mjs/.test(readFileSync(join(dir, f), "utf8"))).sort();
    expect(users).toEqual(["dependabot-cleanup.mjs", "merge-guard.mjs", "merge-watch.mjs"]);
  });
});
