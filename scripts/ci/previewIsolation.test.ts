// Preview isolation (docs/operations/PREVIEW-ISOLATION.md): merge-guard switch, fixed-address/prune tool,
// Production release source check, and the workflow wiring that keeps all of it dormant until the owner's setup.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { evaluate } from "./merge-readiness.mjs";
import { guardDecision, INFRA_PATHS, isolationOn, ownerMergeReasons, readIsolation } from "./merge-guard.mjs";
import { classifyRisk } from "./pr-risk.mjs";
import { deploymentHost, deploymentProblems, projectProblems, pruneCandidates, PREVIEW_PROJECT_NAME, MAX_DELETES_PER_RUN } from "../deployments/preview-alias.mjs";
import { productionReleaseCheck } from "../deployments/releaseCheck.mjs";
import { PROJECT_ID as PRODUCTION_PROJECT_ID } from "../../src/lib/devstats/vercelDeployment.mjs";
import { boundaryProblems, checkProductionRuleset, envPlan, envRule, productionRuleset, productionStartProblem, valueProblems, vapidPair } from "../../.github/tools/setup/previewIsolation.mjs";

const SHA = "a".repeat(40);
const file = (filename: string, patch = "+x") => ({ filename, patch, status: "modified" });
const green = [{ name: "verify", status: "completed", conclusion: "success", started_at: "2026-12-12T00:00:00Z", completed_at: "2026-12-12T00:03:00Z" }];
const high = { author_association: "OWNER", created_at: "2026-12-12T00:05:00Z", body: `MJU-FIND-VERIFY sha=${SHA} risk=high result=pass blockers=0 scope=x` };
const pr = (changed: number) => ({ number: 40, state: "open", draft: false, mergeable: true, mergeable_state: "clean", head: { sha: SHA }, base: { ref: "vercel" }, labels: [], changed_files: changed, user: { login: "oyueo-mm" } });
const decide = (files: ReturnType<typeof file>[], isolation: boolean, { comments = [high] as unknown[], changed = files.length } = {}) =>
  guardDecision(evaluate({ pr: pr(changed), files, checkRuns: green, comments }), { author: "oyueo-mm", files, isolation });

describe("merge-guard with Preview isolation", () => {
  const app = [file("src/lib/auth/session.ts"), file("prisma/migrations/20261212000000_x/migration.sql"), file("src/app/(main)/admin/page.tsx")];
  it("without the switch a high application change stays the owner's merge", () => {
    expect(classifyRisk(app).risk).toBe("high");
    expect(decide(app, false)).toMatchObject({ state: "pending", autoEligible: false, owner: ["high"] });
  });
  it("with the switch it merges automatically, but only with a current high verification", () => {
    expect(decide(app, true)).toMatchObject({ state: "success", autoEligible: true, owner: [] });
    expect(decide(app, true, { comments: [] })).toMatchObject({ state: "pending", autoEligible: false });
    const medium = { ...high, body: high.body.replace("risk=high", "risk=medium") };
    expect(decide(app, true, { comments: [medium] })).toMatchObject({ state: "pending", autoEligible: false });
  });
  it.each([
    ".github/workflows/deploy-preview.yml", ".claude/settings.json", "scripts/ci/merge-guard.mjs", "scripts/deployments/preview-alias.mjs",
    "scripts/cloud/env-setup.sh", "scripts/db/local-test-db.mjs", "scripts/backup/x.mjs", "package.json", "package-lock.json", "tools/package.json",
    "vercel.json", "next.config.ts", "prisma7.config.ts", ".env.preview.local", "certs/x.crt", "src/lib/devstats/vercelDeployment.mjs",
    "src/lib/db/accessPolicy.mjs", ".npmrc", ".vercelignore",
  ])("infrastructure %s stays the owner's merge even with the switch", (path) => {
    const files = [...app, file(path)];
    expect(INFRA_PATHS.some((re) => re.test(path))).toBe(true);
    expect(decide(files, true).owner[0]).toMatch(/^high:infra:/);
    expect(decide(files, true).autoEligible).toBe(false);
  });
  it("a renamed-away infrastructure file counts too", () => {
    const files = [...app, { filename: "src/x.ts", previous_filename: ".github/workflows/ci.yml", patch: "+x", status: "renamed" }];
    expect(decide(files as never, true).autoEligible).toBe(false);
  });
  it("an incomplete or empty file list is the owner's merge (fail-closed)", () => {
    expect(decide(app, true, { changed: 400 }).owner).toContain("high:file-list-incomplete");
    expect(ownerMergeReasons({ risk: "high", riskReasons: [] } as never, { author: "oyueo-mm", files: [], isolation: true })).toContain("high:file-list-incomplete");
  });
  it("policy documents, other authors and approvals are unaffected by the switch", () => {
    expect(ownerMergeReasons({ risk: "medium" } as never, { author: "oyueo-mm", files: [file("docs/operations/PREVIEW-ISOLATION.md")], isolation: true })[0]).toMatch(/^policy:/);
    expect(ownerMergeReasons({ risk: "high", riskReasons: [] } as never, { author: "someone", files: app, isolation: true })).toContain("author:someone");
    expect(ownerMergeReasons({ risk: "high", riskReasons: [] } as never, { author: "oyueo-mm", files: app, approvals: ["approvals-changed:docs/tasks/X.json"], isolation: true })).toContain("approvals-changed:docs/tasks/X.json");
  });
  it("the switch is exactly 'on'; in Actions it comes from the environment, elsewhere from the API, errors mean off", async () => {
    for (const v of ["ON", "true", "1", " on", undefined, ""]) expect(isolationOn(v)).toBe(false);
    expect(isolationOn("on")).toBe(true);
    expect(await readIsolation("o/r", async () => ({ value: "on" }), { GITHUB_ACTIONS: "true", MJU_PREVIEW_ISOLATION: "off" })).toBe(false);
    expect(await readIsolation("o/r", async () => ({ value: "off" }), { GITHUB_ACTIONS: "true", MJU_PREVIEW_ISOLATION: "on" })).toBe(true);
    expect(await readIsolation("o/r", async () => ({ value: "on" }), {})).toBe(true);
    expect(await readIsolation("o/r", async () => { throw new Error("HTTP 403"); }, {})).toBe(false);
  });
});

describe("preview-alias: never the Production project", () => {
  const id = "prj_Preview123";
  it("project checks", () => {
    expect(projectProblems({ projectId: id, project: { id, name: PREVIEW_PROJECT_NAME } })).toEqual([]);
    expect(projectProblems({ projectId: PRODUCTION_PROJECT_ID, project: { id: PRODUCTION_PROJECT_ID, name: PREVIEW_PROJECT_NAME } }).join()).toMatch(/Production/);
    expect(projectProblems({ projectId: id, project: { id, name: "mju-lost-found-vercel" } })).not.toEqual([]);
    expect(projectProblems({ projectId: id, project: null })).not.toEqual([]);
    expect(projectProblems({ projectId: "x", project: { id: "x", name: PREVIEW_PROJECT_NAME } })).not.toEqual([]);
  });
  it("deployment checks", () => {
    const ok = { id: "dpl_abc", projectId: id, readyState: "READY", target: null };
    expect(deploymentProblems(ok, id)).toEqual([]);
    expect(deploymentProblems({ ...ok, projectId: PRODUCTION_PROJECT_ID }, id)).not.toEqual([]);
    expect(deploymentProblems({ ...ok, target: "production" }, id)).not.toEqual([]);
    expect(deploymentProblems({ ...ok, readyState: "ERROR" }, id)).not.toEqual([]);
    expect(deploymentProblems(null, id)).not.toEqual([]);
  });
  it("accepts only a generated deployment URL", () => {
    expect(deploymentHost("https://mju-find-preview-abc123def-oyueo.vercel.app")).toBe("mju-find-preview-abc123def-oyueo.vercel.app");
    for (const bad of ["https://mju-find.vercel.app", "https://mju-lost-found-preview.vercel.app", "http://x-abc123def-oyueo.vercel.app", "https://x-abc123def-oyueo.vercel.app.evil.com", ""]) expect(deploymentHost(bad)).toBeNull();
  });
  it("prune keeps the newest READY ones, the aliased one and every production target", () => {
    const d = (uid: string, created: number, readyState = "READY", target: string | null = null) => ({ uid, created, readyState, target });
    const list = [d("dpl_1", 1), d("dpl_2", 2), d("dpl_3", 3), d("dpl_4", 4), d("dpl_5", 5), d("dpl_e", 6, "ERROR"), d("dpl_b", 7, "BUILDING"), d("dpl_p", 0, "READY", "production")];
    expect(pruneCandidates(list, { keep: 3, protect: ["dpl_1"] }).sort()).toEqual(["dpl_2", "dpl_e"]);
    expect(pruneCandidates(list, { keep: 3 })).not.toContain("dpl_p");
    expect(pruneCandidates(list, { keep: 3 })).not.toContain("dpl_b");
    expect(() => pruneCandidates(list, { keep: 0 })).toThrow();
    const many = Array.from({ length: 30 }, (_, i) => d(`dpl_${i}`, i));
    expect(pruneCandidates(many, { keep: 3 }).length).toBe(MAX_DELETES_PER_RUN);
  });
});

describe("Production release source (deploy.mjs production)", () => {
  const tip = "c".repeat(40);
  it("deploys only the clean origin/production tip once the branch exists", () => {
    expect(productionReleaseCheck({ lsRemoteStatus: 0, tip, head: tip, dirty: false }).ok).toBe(true);
    expect(productionReleaseCheck({ lsRemoteStatus: 0, tip, head: "d".repeat(40), dirty: false }).ok).toBe(false);
    expect(productionReleaseCheck({ lsRemoteStatus: 0, tip, head: tip, dirty: true }).ok).toBe(false);
    expect(productionReleaseCheck({ lsRemoteStatus: 2, tip: undefined, head: tip, dirty: false }).ok).toBe(false);
    expect(productionReleaseCheck({ lsRemoteStatus: null, tip: undefined, head: tip, dirty: false }).ok).toBe(false);
  });
  it("before the setup (no production branch) the existing procedure still works from a clean tree", () => {
    expect(productionReleaseCheck({ lsRemoteStatus: 0, tip: undefined, head: tip, dirty: false }).ok).toBe(true);
    expect(productionReleaseCheck({ lsRemoteStatus: 0, tip: undefined, head: tip, dirty: true }).ok).toBe(false);
  });
});

describe("owner setup tool (pure parts)", () => {
  const PREV = "swqvlihgupranzfzjevb", PROD = "tmifqtyxojtuoejxjrng";
  const db = (ref: string, port: number) => `postgresql://postgres.${ref}:pw@aws-0-ap-northeast-2.pooler.supabase.com:${port}/postgres`;
  const local = { DATABASE_URL: db(PREV, 6543), DIRECT_URL: db(PREV, 5432), NEXT_PUBLIC_SUPABASE_URL: `https://${PREV}.supabase.co` };
  it("copies Preview values, regenerates signing keys, never hands out tokens, skips unknown names", () => {
    const plan = envPlan({
      previewEntries: [{ key: "DATABASE_URL" }, { key: "DIRECT_URL" }, { key: "NEXT_PUBLIC_SUPABASE_URL", value: `https://${PREV}.supabase.co` }, { key: "GOOGLE_CLIENT_ID", value: "prev-client" },
        { key: "GOOGLE_CLIENT_SECRET" }, { key: "VERCEL_API_TOKEN", value: "x" }, { key: "GITHUB_TOKEN" }, { key: "SOMETHING_NEW", value: "1" }, { key: "AUTH_SECRET" }],
      productionEntries: [{ key: "GOOGLE_CLIENT_ID", value: "prod-client" }],
      local,
    }, () => "R");
    const keys = plan.set.map((e) => e.key);
    expect(keys).toEqual(expect.arrayContaining(["DATABASE_URL", "DIRECT_URL", "NEXT_PUBLIC_SUPABASE_URL", "GOOGLE_CLIENT_ID", "AUTH_SECRET", "CRON_SECRET", "WITHDRAWN_IDENTITY_SECRET", "VAPID_PUBLIC_KEY", "VAPID_PRIVATE_KEY"]));
    expect(plan.set.find((e) => e.key === "AUTH_SECRET")?.value).toBe("R");
    expect(plan.ask).toEqual(["GOOGLE_CLIENT_SECRET"]);
    expect(plan.skipped.map((s) => s.key).sort()).toEqual(["GITHUB_TOKEN", "SOMETHING_NEW", "VERCEL_API_TOKEN"]);
    expect(plan.problems).toEqual([]);
  });
  it("refuses Production values and Production database targets", () => {
    const same = envPlan({ previewEntries: [{ key: "GOOGLE_CLIENT_ID", value: "c" }], productionEntries: [{ key: "GOOGLE_CLIENT_ID", value: "c" }], local });
    expect(same.problems.join()).toMatch(/same value as Production/);
    const prodDb = envPlan({ previewEntries: [{ key: "DATABASE_URL", value: db(PROD, 6543) }], productionEntries: [], local });
    expect(prodDb.problems.join()).toMatch(/DATABASE_URL/);
    expect(valueProblems("NEXT_PUBLIC_SUPABASE_URL", `https://${PROD}.supabase.co`, null)).not.toEqual([]);
    expect(valueProblems("DIRECT_URL", "postgresql://u@127.0.0.1/x", null)).not.toEqual([]);
    expect(envRule("PRODUCTION_DB_GATE_URL")).toBe("never");
  });
  it("makes a web-push shaped VAPID pair", () => {
    const p = vapidPair();
    expect(Buffer.from(p.VAPID_PUBLIC_KEY, "base64url")).toHaveLength(65);
    expect(Buffer.from(p.VAPID_PRIVATE_KEY, "base64url")).toHaveLength(32);
  });
  const allowed = { status: 200 }, deniedS = { status: 403 };
  const probes = (over: Record<string, unknown> = {}) => ({
    ownProject: { status: 200, body: { id: "prj_P", name: "mju-find-preview" } }, ownDeployments: allowed, ownAlias: allowed,
    account: { status: 404 }, projectList: { status: 200, body: { projects: [{ id: "prj_P" }] } },
    prodProject: deniedS, prodDeployments: deniedS, prodPatch: deniedS, prodAliasNew: deniedS, prodAliasMove: deniedS, cli: true, ...over,
  });
  it("stores the token only when every Production probe is denied", () => {
    expect(boundaryProblems(probes() as never, { previewId: "prj_P" })).toEqual([]);
    for (const k of ["account", "prodProject", "prodDeployments", "prodPatch", "prodAliasNew", "prodAliasMove"]) {
      expect(boundaryProblems(probes({ [k]: allowed }) as never, { previewId: "prj_P" }).join()).toMatch(k);
      expect(boundaryProblems(probes({ [k]: { status: 500 } }) as never, { previewId: "prj_P" }).join()).toMatch(k);
      expect(boundaryProblems(probes({ [k]: { status: null } }) as never, { previewId: "prj_P" }).join()).toMatch(k);
    }
    expect(boundaryProblems(probes({ ownAlias: deniedS }) as never, { previewId: "prj_P" }).join()).toMatch(/ownAlias/);
    expect(boundaryProblems(probes({ projectList: { status: 200, body: { projects: [{ id: "prj_P" }, { id: "prj_X" }] } } }) as never, { previewId: "prj_P" })).not.toEqual([]);
    expect(boundaryProblems(probes({ ownProject: { status: 200, body: { id: "prj_P", name: "mju-lost-found-vercel" } } }) as never, { previewId: "prj_P" })).not.toEqual([]);
    expect(boundaryProblems(probes({ cli: false }) as never, { previewId: "prj_P" })).not.toEqual([]);
  });
  it("production ruleset: PR + verify + code owner, merge commits, no direct bypass", () => {
    const r = productionRuleset();
    expect(checkProductionRuleset(r)).toEqual([]);
    expect(checkProductionRuleset(null)).toEqual(["missing"]);
    expect(checkProductionRuleset({ ...r, bypass_actors: [{ actor_id: 5, actor_type: "RepositoryRole", bypass_mode: "always" }] })).not.toEqual([]);
    expect(checkProductionRuleset({ ...r, rules: r.rules.filter((x) => x.type !== "required_status_checks") })).not.toEqual([]);
    expect(r.rules.find((x) => x.type === "pull_request")?.parameters).toMatchObject({ require_code_owner_review: true, allowed_merge_methods: ["merge"] });
  });
  it("the production branch starts at the live Production commit only if vercel already contains it", () => {
    expect(productionStartProblem("c".repeat(40), "ahead")).toBeNull();
    expect(productionStartProblem("c".repeat(40), "identical")).toBeNull();
    expect(productionStartProblem("c".repeat(40), "diverged")).not.toBeNull();
    expect(productionStartProblem(null as never, undefined as never)).not.toBeNull();
  });
});

describe("workflow wiring stays dormant until the owner's setup", () => {
  const read = (p: string) => readFileSync(p, "utf8").split("\n").filter((l) => !/^\s*#/.test(l)).join("\n");
  it("every new Preview step is behind MJU_PREVIEW_ISOLATION", () => {
    const t = read(".github/workflows/deploy-preview.yml");
    for (const step of ["preview-alias.mjs check", "prisma migrate deploy", "preview-alias.mjs assign", "preview-alias.mjs prune"]) {
      const at = t.indexOf(step);
      expect(at).toBeGreaterThan(0);
      const block = t.slice(t.lastIndexOf("- name:", at), at);
      expect(block).toMatch(/if: vars\.MJU_PREVIEW_ISOLATION == 'on'/);
    }
    expect(t).not.toMatch(/migrate (dev|reset)|db push/);
    expect(t.indexOf("preview-alias.mjs assign")).toBeGreaterThan(t.indexOf('test "$sha" = "$expected"'));
  });
  it("Production workflows run only from the production branch with the production trusted-commit check", () => {
    expect(read(".github/workflows/deploy-production.yml")).toMatch(/github\.ref == 'refs\/heads\/production'/);
    expect(read(".github/workflows/deploy-production.yml")).toMatch(/TRUSTED_BRANCH: production/);
    expect(read(".github/workflows/rollback-production.yml")).toMatch(/github\.ref == 'refs\/heads\/production'/);
    expect(read(".github/workflows/deploy-preview.yml")).not.toMatch(/refs\/heads\/production/);
  });
  it("merge-guard receives the switch from the repository variable", () => {
    expect(read(".github/workflows/merge-guard.yml")).toMatch(/MJU_PREVIEW_ISOLATION: \$\{\{ vars\.MJU_PREVIEW_ISOLATION \}\}/);
  });
});
