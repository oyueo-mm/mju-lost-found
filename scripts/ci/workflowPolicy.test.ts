// Workflow invariants the trust model depends on (docs/CI_CD.md §3, docs/operations/AUTO-MERGE.md §4).
// Text checks on .github/workflows/*.yml: a change that breaks one of them must be a deliberate, reviewed change here.
import { readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// js-yaml comes with eslint (already installed for lint); loaded untyped so no new dependency or type package is needed
const yaml = createRequire(import.meta.url)("js-yaml") as { load: (text: string) => unknown };

const DIR = join(process.cwd(), ".github", "workflows");
const workflows = readdirSync(DIR).filter((f) => /\.ya?ml$/.test(f)).map((name) => ({ name, text: readFileSync(join(DIR, name), "utf8") }));
const code = (t: string) => t.split("\n").filter((l) => !/^\s*#/.test(l)).join("\n");

describe("workflow policy", () => {
  it.each(workflows)("$name: top-level permissions are explicit", ({ text }) => {
    expect(code(text)).toMatch(/^permissions:/m);
  });

  // PR #81 verification: an unquoted `${{ ... '#' ... }}` was cut at ` #` by YAML and GitHub rejected the whole file.
  // Parse every workflow as YAML and require every `${{` to close within the same value.
  it.each(workflows)("$name: valid YAML with every ${{ }} expression intact", ({ text }) => {
    const doc = yaml.load(text);
    const broken: string[] = [];
    const walk = (v: unknown, at: string) => {
      if (typeof v === "string") {
        // every `${{` must be closed before the next one opens (shell text may hold other `}}`, e.g. `${a}}`)
        if (v.split("${{").slice(1).some((part) => !part.includes("}}"))) broken.push(`${at}: ${v.slice(0, 60)}`);
      } else if (v && typeof v === "object") for (const [k, x] of Object.entries(v)) walk(x, `${at}.${k}`);
    };
    walk(doc, "");
    expect(broken).toEqual([]);
  });

  it("the merge-test job name and the PR events relay line survive YAML parsing whole", () => {
    const ci = yaml.load(workflows.find((w) => w.name === "ci.yml")!.text) as { jobs: { verify: { name: string } } };
    expect(ci.jobs.verify.name).toBe("${{ inputs.pr && format('merge-test #{0} head={1}', inputs.pr, inputs.head) || 'verify' }}");
    const relay = yaml.load(workflows.find((w) => w.name === "pr-events.yml")!.text) as { jobs: Record<string, { steps: { run?: string }[] }> };
    const runs = Object.values(relay.jobs).flatMap((j) => j.steps.map((s) => s.run ?? ""));
    expect(runs.join("\n")).toContain('echo "PR #${PR_NUMBER} ${ACTION}: merge-guard re-judges it from vercel\'s code"');
  });

  it.each(workflows)("$name: every external action is pinned to a commit SHA", ({ text }) => {
    const uses = [...code(text).matchAll(/^\s*(?:-\s*)?uses:\s*([^\s#]+)/gm)].map((m) => m[1]).filter((u) => !u.startsWith("./"));
    for (const u of uses) expect(u).toMatch(/@[0-9a-f]{40}$/);
  });

  it("no workflow uses pull_request_target (GitHub blocks it on public repositories by default; PR events reach merge-guard through the relay)", () => {
    const users = workflows.filter((w) => /pull_request_target/.test(code(w.text))).map((w) => w.name);
    expect(users).toEqual([]);
  });

  it("pr-events.yml is a relay: no permissions, no secrets, no checkout, writes nothing", () => {
    const t = code(workflows.find((w) => w.name === "pr-events.yml")!.text);
    expect(t).toMatch(/^permissions: \{\}$/m);
    expect(t).not.toMatch(/secrets\.|uses:|github\.token|GH_TOKEN/);
    expect(t).toMatch(/^name: PR events$/m);
  });

  it("auto-merge.yml: the App key only in the dormant, owner-gated apply job with environment automerge", () => {
    const t = code(workflows.find((w) => w.name === "auto-merge.yml")!.text);
    const apply = t.slice(t.indexOf("\n  apply:"));
    const plan = t.slice(t.indexOf("\n  plan:"), t.indexOf("\n  probe:"));
    expect(apply).toMatch(/environment: automerge/);
    expect(apply).toMatch(/vars\.MJU_AUTOMERGE == 'on'/);
    expect(apply).toMatch(/github\.triggering_actor == github\.repository_owner/);
    expect(plan).toMatch(/vars\.MJU_AUTOMERGE != 'on'/);
    expect(plan).not.toMatch(/secrets\.|environment:|write/);
    // a probe dispatch runs only the probe job, never the executor
    expect(apply).toMatch(/inputs\.probe != true/);
    expect(plan).toMatch(/inputs\.probe != true/);
    expect([...t.matchAll(/secrets\.([A-Z_]+)/g)].map((m) => m[1])).toEqual(["MJU_AUTOMERGE_APP_KEY", "MJU_AUTOMERGE_APP_KEY"]);
    expect([...apply.matchAll(/secrets\.([A-Z_]+)/g)]).toHaveLength(1);
    expect(t).not.toMatch(/npm (ci|install)|verify\.sh|ref:\s*\$\{\{|refs\/pull\//);
    expect(t).toMatch(/persist-credentials:\s*false/);
    expect(apply.split("\n").filter((l) => /^\s+run:/.test(l)).map((l) => l.trim())).toEqual(["run: node scripts/ci/merge-executor.mjs --apply"]);
    // woken by vercel's push CI after any merge (the schedule is unreliable here, measured 2026-12-16), and the job
    // stays inside the App token's 60-minute life
    expect(apply).toContain("(github.event.workflow_run.event == 'push' && github.event.workflow_run.head_branch == 'vercel')");
    expect(Number(/timeout-minutes: (\d+)/.exec(apply)?.[1])).toBeLessThanOrEqual(60);
  });

  it("auto-merge.yml probe: owner dispatch on vercel only, a statuses-only App token, nothing but app-probe.mjs", () => {
    const t = code(workflows.find((w) => w.name === "auto-merge.yml")!.text);
    const probe = t.slice(t.indexOf("\n  probe:"), t.indexOf("\n  apply:"));
    const cond = /if: >-\n([\s\S]*?)\n    runs-on/.exec(probe)?.[1] ?? "";
    for (const c of ["vars.MJU_AUTOMERGE == 'on'", "github.ref == 'refs/heads/vercel'", "github.event_name == 'workflow_dispatch'", "inputs.probe == true", "github.triggering_actor == github.repository_owner"]) expect(cond).toContain(c);
    expect(cond).not.toMatch(/\|\|/);
    expect(probe).toMatch(/environment: automerge/);
    // the App token asks for statuses write only (no contents / pull requests / workflows / issues: it cannot merge)
    expect([...probe.matchAll(/^\s+permission-([a-z-]+):/gm)].map((m) => m[1])).toEqual(["statuses"]);
    // the job's own GITHUB_TOKEN reads the checkout only
    expect(/permissions:\n((?:\s{6}.+\n)+)/.exec(probe)?.[1].trim()).toBe("contents: read");
    expect(probe.split("\n").filter((l) => /^\s+run:/.test(l)).map((l) => l.trim())).toEqual(["run: node scripts/ci/app-probe.mjs"]);
    expect(probe).not.toMatch(/github\.token|GH_TOKEN/);
    expect(Number(/timeout-minutes: (\d+)/.exec(probe)?.[1])).toBeLessThanOrEqual(10);
  });

  it("ci.yml merge-test: own check name, own concurrency group, same-repository heads only, no cache saved", () => {
    const t = code(workflows.find((w) => w.name === "ci.yml")!.text);
    expect(t).toContain(`name: "\${{ inputs.pr && format('merge-test #{0} head={1}', inputs.pr, inputs.head) || 'verify' }}"`);
    expect(t).toContain("(inputs.pr && format('merge-test-{0}', inputs.pr))");
    expect(t).toMatch(/git ls-remote --heads origin \| awk '\{print \$1\}' \| grep -qx "\$HEAD_SHA"/);
    expect(t).toContain("cache: ${{ inputs.pr == '' && 'npm' || '' }}");
    expect(t).toMatch(/- uses: actions\/cache@[0-9a-f]{40}[^\n]*\n\s+if: inputs\.pr == ''/);
    expect(t).not.toMatch(/secrets\./);
  });

  it("trusted-commit.sh counts only the push CI run of a commit (a merge-test on the tip tested tip + PR)", () => {
    expect(readFileSync(join(process.cwd(), "scripts", "ci", "trusted-commit.sh"), "utf8")).toMatch(/runs\?head_sha=\$\{GITHUB_SHA\}&status=success&event=push/);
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

  it("no workflow turns auto-merge on or merges by itself (merges only inside merge-executor.mjs)", () => {
    for (const w of workflows) expect(code(w.text)).not.toMatch(/enablePullRequestAutoMerge|merge-watch\.mjs (enable|drain)|pulls\/[^\s]*\/merge(\s|$)/);
  });

  it("merge-guard: one cancel-in-progress group per PR for all events, owner comments only, vercel PRs only", () => {
    const t = code(workflows.find((w) => w.name === "merge-guard.yml")!.text);
    const group = /group:\s*(.+)/.exec(t)![1];
    for (const k of ["github.event.pull_request.number", "github.event.issue.number", "github.event.workflow_run.pull_requests[0].number"]) expect(group).toContain(k);
    expect(t).toMatch(/cancel-in-progress:\s*true/);
    expect(t).toMatch(/author_association == 'OWNER'/);
    expect(t).toMatch(/workflows:\s*\[CI, PR events\]\s*\n\s*types:\s*\[requested, completed\]/);
    // job-level: a run whose `if` skips the job never enters the group (cannot cancel a running guard)
    expect(t).toMatch(/\n {2}guard:\n {4}concurrency:/);
    expect(t).not.toMatch(/^concurrency:/m);
  });

  it("merge-guard: the schedule only re-checks stalled auto-merge (no other mode, no merge)", () => {
    const t = code(workflows.find((w) => w.name === "merge-guard.yml")!.text);
    expect(t).toMatch(/schedule:\s*\n\s*- cron:/);
    const run = t.slice(t.indexOf('if [ "$EVENT" = "schedule" ]'));
    expect(run.split("\n")[1].trim()).toBe("node scripts/ci/merge-guard.mjs --stalled --apply");
  });

  it("only the automation scripts import the write helpers (2026-12-17: + owner-approval, integrity-watch, protected workflows; 2026-12-18: + app-probe, statuses-only probe)", () => {
    const dir = join(process.cwd(), "scripts", "ci");
    const users = readdirSync(dir).filter((f) => /\.mjs$/.test(f) && f !== "github-write.mjs" && /github-write\.mjs/.test(readFileSync(join(dir, f), "utf8"))).sort();
    expect(users).toEqual(["app-probe.mjs", "dependabot-cleanup.mjs", "integrity-watch.mjs", "merge-executor.mjs", "merge-guard.mjs", "merge-watch.mjs", "owner-approval.mjs"]);
    // the probe uses the probe writer and nothing else
    expect([...readFileSync(join(dir, "app-probe.mjs"), "utf8").matchAll(/import \{([^}]+)\} from "\.\/github-write\.mjs"/g)].map((m) => m[1].trim())).toEqual(["postAppProbeStatus"]);
  });

  it("hardening workflows: owner approval waits in environment owner-approval before any App write; integrity watch only reads, alerts and asks", () => {
    const oa = code(workflows.find((w) => w.name === "owner-approval.yml")!.text);
    expect(oa).toMatch(/workflow_dispatch:/);
    expect(oa).not.toMatch(/pull_request_target|pull_request:|push:/);
    const approve = oa.slice(oa.indexOf("\n  approve:"), oa.indexOf("\n  apply:"));
    expect(approve).toMatch(/environment:\s*owner-approval/);
    const apply = oa.slice(oa.indexOf("\n  apply:"));
    expect(apply).toMatch(/needs:\s*\[?\s*approve/);
    expect(apply).toMatch(/environment:\s*automerge/);
    // nothing before the approval job holds the App key
    expect(oa.slice(0, oa.indexOf("\n  apply:"))).not.toMatch(/MJU_AUTOMERGE_APP_KEY/);
    const iw = code(workflows.find((w) => w.name === "integrity-watch.yml")!.text);
    expect(iw).not.toMatch(/MJU_AUTOMERGE_APP_KEY|environment:/);
    expect(iw).not.toMatch(/contents:\s*write|pull-requests:\s*write|statuses:\s*write/);
  });
});
