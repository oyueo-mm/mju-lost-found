// Preview isolation (docs/operations/PREVIEW-ISOLATION.md): merge-guard switch, fixed-address/prune tool,
// Production release source check, and the workflow wiring that keeps all of it dormant until the owner's setup.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { evaluate } from "./merge-readiness.mjs";
import { guardDecision, INFRA_PATHS, isolationOn, ownerMergeReasons, readIsolation } from "./merge-guard.mjs";
import { classifyRisk } from "./pr-risk.mjs";
import { deploymentHost, deploymentProblems, productionDeniedProblems, projectProblems, pruneCandidates, PREVIEW_PROJECT_NAME, MAX_DELETES_PER_RUN } from "../deployments/preview-alias.mjs";
import { productionReleaseCheck } from "../deployments/releaseCheck.mjs";
import { optionalAliasDeployment, recordProjectId } from "../deployments/record.mjs";
import { PROJECT_ID as PRODUCTION_PROJECT_ID } from "../../src/lib/devstats/vercelDeployment.mjs";
import { ALIAS_STEP, DEPLOY_STEP, aliasDeletePath, leftoverProbeAliases, boundaryProblems, checkProductionRuleset, cliBodyProblem, envPlan, envRule, existingBranchProblem, googlePairProblem, ISOLATED_TOKEN_NAME, isolatedTokenName, jwtRef, newTokenProvenProblem, OPTIONAL_KEYS, ownershipProblems, PRODUCTION_PROBES, productionRuleset, productionStartProblem, shapeProblems, tokensToRevoke, valueProblems, vapidPair } from "../../.github/tools/setup/previewIsolation.mjs";

const SHA = "a".repeat(40);
const file = (filename: string, patch = "+x") => ({ filename, patch, status: "modified" });
const green = [{ name: "verify", status: "completed", conclusion: "success", started_at: "2026-12-12T00:00:00Z", completed_at: "2026-12-12T00:03:00Z" }];
const high = { author_association: "OWNER", created_at: "2026-12-12T00:05:00Z", body: `MJU-FIND-VERIFY sha=${SHA} risk=high result=pass blockers=0 scope=x` };
const pr = (changed: number) => ({ number: 40, state: "open", draft: false, mergeable: true, mergeable_state: "clean", head: { sha: SHA }, base: { ref: "vercel" }, labels: [], changed_files: changed, user: { login: "oyueo-mm" } });
const decide = (files: ReturnType<typeof file>[], isolation: boolean, { comments = [high] as unknown[], changed = files.length } = {}) =>
  guardDecision(evaluate({ pr: pr(changed), files, checkRuns: green, comments }), { author: "oyueo-mm", files, isolation });

describe("merge-guard with Preview isolation", () => {
  // a NEW, additive migration (2026-12-16: editing an existing migration or destructive SQL is the owner's merge,
  // merge-guard irreversibleDataChanges, covered in mergeExecutor.test.ts)
  const migration = { filename: "prisma/migrations/20261212000000_x/migration.sql", patch: "+ALTER TABLE \"Post\" ADD COLUMN \"x\" TEXT;", status: "added" };
  const app = [file("src/lib/auth/session.ts"), migration, file("src/app/(main)/admin/page.tsx")];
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
    "src/lib/db/accessPolicy.mjs", ".npmrc", ".vercelignore", "src/lib/db/tls.ts", "scripts/dev/gh-get.mjs", "scripts/context/task-state.mjs",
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
    const rules = [{ type: "deletion" }, { type: "non_fast_forward" }, { type: "pull_request" }, { type: "required_status_checks" }];
    const api = (variable: string, branchRules: unknown = rules) => async (path: string) => (path.endsWith("/rules/branches/production") ? branchRules : { value: variable });
    expect(await readIsolation("o/r", api("on"), { GITHUB_ACTIONS: "true", MJU_PREVIEW_ISOLATION: "off" })).toBe(false);
    expect(await readIsolation("o/r", api("off"), { GITHUB_ACTIONS: "true", MJU_PREVIEW_ISOLATION: "on" })).toBe(true);
    expect(await readIsolation("o/r", api("on"), {})).toBe(true);
    expect(await readIsolation("o/r", async () => { throw new Error("HTTP 403"); }, {})).toBe(false);
  });
  it("the switch alone is not enough: the protected production branch must exist", async () => {
    const env = { GITHUB_ACTIONS: "true", MJU_PREVIEW_ISOLATION: "on" };
    expect(await readIsolation("o/r", async () => [], env)).toBe(false);
    expect(await readIsolation("o/r", async () => [{ type: "deletion" }, { type: "non_fast_forward" }], env)).toBe(false);
    expect(await readIsolation("o/r", async () => ({ message: "x" }), env)).toBe(false);
    expect(await readIsolation("o/r", async () => { throw new Error("HTTP 404"); }, env)).toBe(false);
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
    const d = (uid: string, created: number, readyState = "READY", target: string | null = null, name = PREVIEW_PROJECT_NAME) => ({ uid, name, created, readyState, target });
    const list = [d("dpl_1", 1), d("dpl_2", 2), d("dpl_3", 3), d("dpl_4", 4), d("dpl_5", 5), d("dpl_e", 6, "ERROR"), d("dpl_b", 7, "BUILDING"), d("dpl_p", 0, "READY", "production")];
    expect(pruneCandidates(list, { keep: 3, protect: ["dpl_1"] }).sort()).toEqual(["dpl_2", "dpl_e"]);
    expect(pruneCandidates(list, { keep: 3 })).not.toContain("dpl_p");
    expect(pruneCandidates(list, { keep: 3 })).not.toContain("dpl_b");
    expect(() => pruneCandidates(list, { keep: 0 })).toThrow();
    const many = Array.from({ length: 30 }, (_, i) => d(`dpl_${i}`, i));
    expect(pruneCandidates(many, { keep: 3 }).length).toBe(MAX_DELETES_PER_RUN);
    expect(pruneCandidates([...list, d("dpl_x", 0, "READY", null, "mju-lost-found-vercel")], { keep: 3 })).not.toContain("dpl_x");
  });
  it("every token run re-proves that the Production project is denied", () => {
    for (const s of [401, 403, 404]) expect(productionDeniedProblems(s)).toEqual([]);
    for (const s of [200, 400, 500, null]) expect(productionDeniedProblems(s)).not.toEqual([]);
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
      local,
    }, () => "R");
    const keys = plan.set.map((e) => e.key);
    expect(keys).toEqual(expect.arrayContaining(["DATABASE_URL", "DIRECT_URL", "NEXT_PUBLIC_SUPABASE_URL", "GOOGLE_CLIENT_ID", "AUTH_SECRET", "CRON_SECRET", "WITHDRAWN_IDENTITY_SECRET", "VAPID_PUBLIC_KEY", "VAPID_PRIVATE_KEY"]));
    expect(plan.set.find((e) => e.key === "AUTH_SECRET")?.value).toBe("R");
    expect(plan.ask).toEqual(["GOOGLE_CLIENT_SECRET"]);
    expect(plan.skipped.map((s) => s.key).sort()).toEqual(["GITHUB_TOKEN", "SOMETHING_NEW", "VERCEL_API_TOKEN"]);
    expect(plan.problems).toEqual([]);
  });
  it("refuses Production database targets; shared configuration (one Google OAuth client) is not a problem", () => {
    const prodDb = envPlan({ previewEntries: [{ key: "DATABASE_URL", value: db(PROD, 6543) }], local });
    expect(prodDb.problems.join()).toMatch(/DATABASE_URL/);
    expect(valueProblems("NEXT_PUBLIC_SUPABASE_URL", `https://${PROD}.supabase.co`)).not.toEqual([]);
    expect(valueProblems("DIRECT_URL", "postgresql://u@127.0.0.1/x")).not.toEqual([]);
    expect(envRule("PRODUCTION_DB_GATE_URL")).toBe("never");
    expect(envPlan({ previewEntries: [{ key: "GOOGLE_ORG_SCOPE_ENABLED", value: "true" }, { key: "GOOGLE_CLIENT_ID", value: "c" }], local }).problems).toEqual([]);
  });
  const jwt = (payload: object) => `${Buffer.from('{"alg":"HS256"}').toString("base64url")}.${Buffer.from(JSON.stringify(payload)).toString("base64url")}.sig`;
  it("a Supabase JWT key must name the Preview project (the ref sits inside base64, so a text search misses it)", () => {
    const prodKey = jwt({ iss: "supabase", ref: PROD, role: "service_role" });
    expect(prodKey.includes(PROD)).toBe(false);
    expect(jwtRef(prodKey)).toBe(PROD);
    expect(jwtRef("sb_secret_abc")).toBeNull();
    expect(valueProblems("SUPABASE_SERVICE_ROLE_KEY", prodKey).join()).toMatch(/Production/);
    expect(envPlan({ previewEntries: [{ key: "NEXT_PUBLIC_SUPABASE_ANON_KEY", value: jwt({ ref: PROD, role: "anon" }) }], local }).problems.join()).toMatch(/Production/);
    expect(ownershipProblems("SUPABASE_SERVICE_ROLE_KEY", prodKey, {}).join()).toMatch(/Production/);
    expect(ownershipProblems("SUPABASE_SERVICE_ROLE_KEY", jwt({ ref: "someoneelse00000000x" }), {})).not.toEqual([]);
    expect(ownershipProblems("SUPABASE_SERVICE_ROLE_KEY", jwt({ ref: PREV, role: "service_role" }), {})).toEqual([]);
  });
  it("an sb_* key (no ref inside) must be accepted by the Preview project while a fake key is not; no answer is a refusal", () => {
    expect(ownershipProblems("SUPABASE_SERVICE_ROLE_KEY", "sb_secret_x", { apikeyStatus: 200, fakeApikeyStatus: 401 })).toEqual([]);
    expect(ownershipProblems("SUPABASE_SERVICE_ROLE_KEY", "sb_secret_x", { apikeyStatus: 200, fakeApikeyStatus: 403 })).toEqual([]);
    for (const f of [200, 500, null, undefined]) expect(ownershipProblems("SUPABASE_SERVICE_ROLE_KEY", "sb_secret_x", { apikeyStatus: 200, fakeApikeyStatus: f }).join()).toMatch(/fake key/);
    for (const s of [401, 403, 500, null]) expect(ownershipProblems("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", "sb_publishable_x", { apikeyStatus: s, fakeApikeyStatus: 401 })).not.toEqual([]);
    expect(ownershipProblems("SUPABASE_SERVICE_ROLE_KEY", "sb_secret_x", {})).not.toEqual([]);
  });
  it("the realtime signing key must be a Preview signing key and not a Production one", () => {
    const key = { kty: "EC", crv: "P-256", kid: "k-preview", x: "X1", y: "Y1", d: "D" };
    const v = JSON.stringify(key);
    const pub = (kid: string, x: string, y: string) => ({ keys: [{ kid, x, y }] });
    expect(ownershipProblems("MJU_REALTIME_PRIVATE_JWK", v, { previewJwks: pub("k-preview", "X1", "Y1"), productionJwks: pub("k-prod", "X2", "Y2") })).toEqual([]);
    expect(ownershipProblems("MJU_REALTIME_PRIVATE_JWK", v, { previewJwks: pub("k-preview", "X1", "Y1"), productionJwks: pub("other", "X1", "Y1") }).join()).toMatch(/Production signing key/);
    expect(ownershipProblems("MJU_REALTIME_PRIVATE_JWK", v, { previewJwks: pub("k-x", "X9", "Y9"), productionJwks: pub("k-prod", "X2", "Y2") }).join()).toMatch(/not among the Preview/);
    expect(ownershipProblems("MJU_REALTIME_PRIVATE_JWK", v, { previewJwks: pub("k-preview", "X1", "Y1"), productionJwks: null })).not.toEqual([]);
    expect(ownershipProblems("MJU_REALTIME_PRIVATE_JWK", "{}", { previewJwks: pub("a", "b", "c"), productionJwks: pub("d", "e", "f") })).not.toEqual([]);
    expect(ownershipProblems("GOOGLE_CLIENT_SECRET", "anything", {})).toEqual([]);
  });
  it("Vercel CLI api bodies are single plain objects (an array arrives as \"[object Object]\" and is refused as Invalid JSON)", () => {
    expect(cliBodyProblem(undefined)).toBeNull();
    expect(cliBodyProblem({ key: "A", value: "v", target: ["preview"] })).toBeNull();
    for (const b of [[{ key: "A" }], [], null, "text", 1]) expect(cliBodyProblem(b)).toMatch(/plain JSON object/);
    const setup = readFileSync(".github/tools/setup/preview-isolation-setup.mjs", "utf8");
    expect(setup).toMatch(/const bodyProblem = cliBodyProblem\(body\);\s*if \(bodyProblem\) throw/);
    expect(setup).not.toMatch(/vapi\("(POST|PUT|PATCH)",[^;\n]*\.map\(/);
  });
  it("the deployment recorder reads the project Deploy Preview deploys to, not a hard-coded Production id", () => {
    expect(recordProjectId({ VERCEL_PROJECT_ID: "prj_PreviewOnly123" })).toBe("prj_PreviewOnly123");
    for (const v of [undefined, "", "prj_", "x/../prj_a", "prj_a?b=1"]) expect(recordProjectId({ VERCEL_PROJECT_ID: v })).toBe(PRODUCTION_PROJECT_ID);
    const src = readFileSync("scripts/deployments/record.mjs", "utf8");
    expect(src).not.toMatch(/projectId=\$\{PROJECT_ID\}|\/v9\/projects\/\$\{PROJECT_ID\}/);
    // the fixed address may point nowhere yet (released by the setup, moved after recording): never fails the record
    expect(optionalAliasDeployment(() => ({ deploymentId: "dpl_abc" }))).toBe("dpl_abc");
    expect(optionalAliasDeployment(() => null)).toBeNull();
    expect(optionalAliasDeployment(() => { throw new Error("vercel api /v4/aliases/x failed (exit 1)"); })).toBeNull();
    expect(src).toMatch(/optionalAliasDeployment\(\(\) => vercelApi\(`\/v4\/aliases\//);
  });
  it("aliases are deleted by id (Vercel answers 404 to a name), and only the boundary probe's leftovers are swept", () => {
    expect(aliasDeletePath({ uid: "abc123XYZ", alias: "mju-lost-found-preview.vercel.app" }, "teamId=team_1")).toBe("/v2/aliases/abc123XYZ?teamId=team_1");
    expect(aliasDeletePath({ id: "def456" }, "teamId=t")).toBe("/v2/aliases/def456?teamId=t");
    for (const a of [null, {}, { alias: "x.vercel.app" }, { uid: "a/b" }, { uid: "x?y" }]) expect(aliasDeletePath(a, "teamId=t")).toBeNull();
    const list = [
      { alias: "mju-boundary-0a1b2c3d.vercel.app", uid: "u1" }, { alias: "mju-boundary-0a1b2c3d-n.vercel.app", uid: "u2" }, { alias: "mju-boundary-0a1b2c3d-own.vercel.app", uid: "u3" },
      { alias: "mju-lost-found-preview.vercel.app", uid: "u4" }, { alias: "mju-find.vercel.app", uid: "u5" }, { alias: "mju-boundary-zzzz.vercel.app", uid: "u6" }, { alias: "x-mju-boundary-0a1b2c3d.vercel.app", uid: "u7" },
    ];
    expect(leftoverProbeAliases(list).map((a) => a.uid)).toEqual(["u1", "u2", "u3"]);
    expect(leftoverProbeAliases(null)).toEqual([]);
    const setup = readFileSync(".github/tools/setup/preview-isolation-setup.mjs", "utf8");
    expect(setup).not.toMatch(/vapi(Or)?\("DELETE", `\/v2\/aliases\/\$\{(a|PREVIEW_ALIAS|name)\}/);
  });
  it("a Google secret is used only when Google says it pairs with the id; anything else is refused", () => {
    expect(googlePairProblem(400, { error: "invalid_grant" })).toBeNull();
    expect(googlePairProblem(401, { error: "invalid_client" })).toMatch(/does not belong/);
    expect(googlePairProblem(401, { error: "unauthorized_client" })).toMatch(/does not belong/);
    for (const [s, b] of [[500, null], [null, null], [400, { error: "invalid_request" }]] as const) expect(googlePairProblem(s, b)).toMatch(/inconclusive/);
    expect(shapeProblems("GOOGLE_CLIENT_ID", "123-abc.apps.googleusercontent.com")).toEqual([]);
    expect(shapeProblems("GOOGLE_CLIENT_ID", "not-a-client")).not.toEqual([]);
    expect(shapeProblems("ADMIN_ACTIVITY_VIEWER_IDS", "150, 151")).toEqual([]);
    expect(shapeProblems("ADMIN_ACTIVITY_VIEWER_IDS", "150;x")).not.toEqual([]);
    expect(OPTIONAL_KEYS.has("ADMIN_ACTIVITY_VIEWER_IDS")).toBe(true);
    expect(OPTIONAL_KEYS.has("GOOGLE_CLIENT_SECRET")).toBe(false);
  });
  it("revokes old Preview tokens only, and other isolated tokens only when the stored one's name is known", () => {
    const name = isolatedTokenName(new Date("2026-12-12T20:31:59Z"));
    expect(name).toBe("gha-preview-isolated-20261212-2031");
    expect(ISOLATED_TOKEN_NAME.test(name)).toBe(true);
    const stored = "2026-12-12T20:40:00Z", old = Date.parse("2026-11-01T00:00:00Z"), fresh = Date.parse("2026-12-12T20:31:00Z");
    const list = [{ id: "t1", name: "gha-preview-2026-11-01", createdAt: old }, { id: "t2", name, createdAt: fresh }, { id: "t3", name: "gha-preview-isolated-20260901-0101", createdAt: old },
      { id: "t4", name: "my laptop", createdAt: old }, { id: "t5", name: "gha-production", createdAt: old }, { name: "gha-preview-2026-01-01", createdAt: old }];
    const ids = (r: { revoke: Array<{ id: string }> }) => r.revoke.map((t) => t.id).sort();
    expect(ids(tokensToRevoke(list, name, stored))).toEqual(["t1", "t3"]);
    expect(tokensToRevoke(list, name, stored).problem).toBeNull();
  });
  it("revokes nothing unless the stored token is identified beyond doubt, and never a token made around the setup", () => {
    const stored = "2026-12-12T20:40:00Z", old = Date.parse("2026-11-01T00:00:00Z"), fresh = Date.parse("2026-12-12T20:31:00Z");
    const name = "gha-preview-isolated-20261212-2031";
    const base = [{ id: "t1", name: "gha-preview-2026-11-01", createdAt: old }];
    // no recorded name, the name missing (typo in the dashboard), or two tokens with it: nothing at all
    for (const [list, keep] of [[[...base, { id: "t2", name, createdAt: fresh }], null], [[...base, { id: "t2", name: "gha-preview-isolated-20261212-2032", createdAt: fresh }], name],
      [[...base, { id: "t2", name, createdAt: fresh }, { id: "t9", name, createdAt: fresh }], name]] as const) {
      const r = tokensToRevoke(list as never, keep as never, stored);
      expect(r.revoke).toEqual([]);
      expect(r.problem).not.toBeNull();
    }
    // the new token created under the old naming habit (gha-preview-<date>) or a stray one made during the setup is kept
    const sloppy = [...base, { id: "t2", name, createdAt: fresh }, { id: "t6", name: "gha-preview-2026-12-12", createdAt: fresh }, { id: "t7", name: "gha-preview-isolated-20261212-2032", createdAt: fresh }, { id: "t8", name: "gha-preview-2026-10-01", createdAt: fresh }];
    expect(tokensToRevoke(sloppy, name, stored).revoke.map((t) => t.id)).toEqual(["t1"]);
    expect(tokensToRevoke(sloppy, name, "?").revoke).toEqual([]);
    // an old-looking token whose creation time cannot be read stops the whole revoke (reported, nothing deleted)
    const undated = tokensToRevoke([...base, { id: "t2", name, createdAt: fresh }, { id: "t5", name: "gha-preview-2026-10-01" }], name, stored);
    expect(undated.revoke).toEqual([]);
    expect(undated.problem).toMatch(/creation time/);
  });
  it("a Supabase key of the wrong kind is refused (a secret key must never be NEXT_PUBLIC_)", () => {
    const jwt = (payload: object) => `e30.${Buffer.from(JSON.stringify(payload)).toString("base64url")}.s`;
    expect(shapeProblems("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", "sb_secret_x")).not.toEqual([]);
    expect(shapeProblems("NEXT_PUBLIC_SUPABASE_ANON_KEY", jwt({ ref: "r", role: "service_role" }))).not.toEqual([]);
    expect(shapeProblems("SUPABASE_SERVICE_ROLE_KEY", "sb_publishable_x")).not.toEqual([]);
    expect(shapeProblems("SUPABASE_SERVICE_ROLE_KEY", jwt({ ref: "r", role: "anon" }))).not.toEqual([]);
    expect(shapeProblems("SUPABASE_SERVICE_ROLE_KEY", "sb_secret_x")).toEqual([]);
    expect(shapeProblems("NEXT_PUBLIC_SUPABASE_ANON_KEY", jwt({ ref: "r", role: "anon" }))).toEqual([]);
  });
  it("the old token goes only after a Deploy Preview run with the new one moved the fixed address", () => {
    const at = "2026-12-12T20:00:00Z";
    const run = (over: object) => ({ id: 1, created_at: "2026-12-12T20:05:00Z", head_branch: "vercel", conclusion: "success", steps: [{ name: ALIAS_STEP, conclusion: "success" }], ...over });
    expect(newTokenProvenProblem({ storedAt: at, runs: [run({})] })).toBeNull();
    expect(newTokenProvenProblem({ storedAt: at, runs: [run({ created_at: "2026-12-12T19:59:00Z" })] })).not.toBeNull();
    expect(newTokenProvenProblem({ storedAt: at, runs: [run({ conclusion: "failure" })] })).not.toBeNull();
    expect(newTokenProvenProblem({ storedAt: at, runs: [run({ steps: [{ name: ALIAS_STEP, conclusion: "skipped" }] })] })).not.toBeNull();
    expect(newTokenProvenProblem({ storedAt: at, runs: [run({ head_branch: "other" })] })).not.toBeNull();
    expect(newTokenProvenProblem({ storedAt: "?", runs: [run({})] })).not.toBeNull();
    const wf = readFileSync(".github/workflows/deploy-preview.yml", "utf8");
    expect(wf).toContain(`- name: ${ALIAS_STEP}\n`);
    expect(wf).toContain(`- name: ${DEPLOY_STEP}\n`);
  });
  it("an existing production branch is adopted only when it holds nothing unreviewed", () => {
    const live = "a".repeat(40), tip = "b".repeat(40);
    expect(existingBranchProblem({ tip: live, liveSha: live })).toBeNull();
    expect(existingBranchProblem({ tip, liveSha: live, liveToTip: "ahead", tipToVercel: "ahead" })).toBeNull();
    expect(existingBranchProblem({ tip, liveSha: live, liveToTip: "ahead", tipToVercel: "identical" })).toBeNull();
    expect(existingBranchProblem({ tip, liveSha: live, liveToTip: "ahead", tipToVercel: "diverged" })).toMatch(/vercel does not/);
    expect(existingBranchProblem({ tip, liveSha: live, liveToTip: "diverged", tipToVercel: "ahead" })).toMatch(/does not descend/);
    expect(existingBranchProblem({ tip, liveSha: live, liveToTip: "behind", tipToVercel: "ahead" })).not.toBeNull();
    expect(existingBranchProblem({ tip, liveSha: null })).not.toBeNull();
    expect(existingBranchProblem({ tip: undefined, liveSha: live })).not.toBeNull();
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
    prodProject: deniedS, prodDeployments: deniedS, prodEnv: deniedS, prodPatch: deniedS, prodAliasNew: deniedS, prodAliasMove: deniedS, cli: true, ...over,
  });
  it("stores the token only when every Production probe is denied", () => {
    expect(boundaryProblems(probes() as never, { previewId: "prj_P" })).toEqual([]);
    expect(PRODUCTION_PROBES).toEqual(expect.arrayContaining(["account", "prodProject", "prodDeployments", "prodEnv", "prodPatch", "prodAliasNew", "prodAliasMove"]));
    for (const k of PRODUCTION_PROBES) {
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
