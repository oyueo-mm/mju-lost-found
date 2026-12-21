// Cloud release pipeline (docs/operations/PRODUCTION-OPS.md): decisions and workflow wiring.
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";
import { gateProblems, migrationSafety, pendingMigrations, previewProblems, releaseMigrations, resolvePreviousTarget, watchPlan } from "./releasePolicy.mjs";
import { checkRollbackTarget } from "./rollbackPolicy.mjs";
import { alertBody, issueAction } from "./production-watch.mjs";
import { check, pageResult, versionResult } from "./production-smoke.mjs";
import { pickBranch, releaseBody } from "./release-pr.mjs";
import { vercelApi } from "./vercelApi.mjs";

// js-yaml comes with eslint; loaded untyped as in scripts/ci/workflowPolicy.test.ts
const yaml = createRequire(import.meta.url)("js-yaml") as { load: (text: string) => unknown };
const S = (c: string) => c.repeat(40);

describe("migrations of a release", () => {
  it("only new migration folders are accepted", () => {
    const a = "A\tprisma/migrations/20270101000000_new/migration.sql";
    expect(releaseMigrations(`${a}\n`)).toEqual({ added: ["20270101000000_new"], problems: [] });
    expect(releaseMigrations("")).toEqual({ added: [], problems: [] });
    for (const bad of ["M\tprisma/migrations/20270101000000_new/migration.sql", "D\tprisma/migrations/20270101000000_new/migration.sql", "A\tprisma/migrations/20270101000000_new/extra.sql", "M\tprisma/migrations/migration_lock.toml", "A\tprisma/migrations/x y/migration.sql"]) {
      expect(releaseMigrations(bad).problems).toHaveLength(1);
    }
  });
  it("the three real 2026-12 migrations are additive and rollback-safe", () => {
    for (const name of ["20261216000000_keyword_alert_active_until", "20261217000000_stage5_ownership_feedback", "20261217100000_stage5_rating_consent"]) {
      expect(migrationSafety(name, readFileSync(`prisma/migrations/${name}/migration.sql`, "utf8")).problems).toEqual([]);
    }
  });
  it.each([
    ["DROP TABLE \"A\";"], ["ALTER TABLE \"A\" DROP COLUMN b;"], ["UPDATE \"A\" SET b = 1;"], ["DELETE FROM \"A\";"], ["GRANT SELECT ON \"A\" TO anon;"],
    ["ALTER TABLE \"A\" ADD COLUMN b text NOT NULL;"], ["ALTER TABLE \"A\" ADD COLUMN a text, ADD COLUMN b text NOT NULL;"], ["ALTER TABLE \"A\" ALTER COLUMN b TYPE int;"], ["ALTER TABLE \"A\" DISABLE ROW LEVEL SECURITY;"],
    ["DO $$ BEGIN DELETE FROM \"A\"; END $$;"], ["DO $$ BEGIN EXECUTE format('GRANT ALL ON x TO %I', r); END $$;"],
    ["DO $$ BEGIN EXECUTE format('REVOKE ALL ON x FROM %I', r); PERFORM drop_all(); END $$;"],
    ["DO $$ BEGIN EXECUTE format('REVOKE ALL ON x FROM %I; DROP TABLE y', r); EXECUTE evil; END $$;"],
    ["CREATE FUNCTION f() RETURNS int LANGUAGE sql AS $$ SELECT 1 $$;"],
  ])("goes to the manual procedure: %s", (sql) => {
    expect(migrationSafety("m", sql).problems.length).toBeGreaterThan(0);
  });
  it("NOT NULL with a default is fine; a new constraint is only noted", () => {
    expect(migrationSafety("m", 'ALTER TABLE "A" ADD COLUMN b boolean NOT NULL DEFAULT false;')).toEqual({ problems: [], notes: [] });
    expect(migrationSafety("m", 'ALTER TABLE "A" ADD CONSTRAINT c CHECK (b IS NOT NULL);')).toMatchObject({ problems: [], notes: [expect.stringMatching(/제약/)] });
  });
  it("applies only when the database is exactly where the release expects it", () => {
    const local = { a: "1", b: "2", c: "3" };
    const row = (migration_name: string, checksum: string, applied = true, rolled_back = false) => ({ migration_name, checksum, applied, rolled_back });
    expect(pendingMigrations(local, [row("a", "1")], ["b", "c"])).toEqual(["b", "c"]);
    expect(pendingMigrations(local, [row("a", "1"), row("b", "2")], ["b", "c"])).toEqual(["c"]);
    expect(pendingMigrations(local, [row("a", "1"), row("b", "2"), row("c", "3")], ["b", "c"])).toEqual([]);
    expect(() => pendingMigrations(local, [row("a", "1")], ["b"])).toThrow(/승인 목록에 없는/);
    expect(() => pendingMigrations(local, [row("a", "X")], ["b", "c"])).toThrow(/내용이 저장소와 다름/);
    expect(() => pendingMigrations(local, [row("a", "1"), row("z", "9")], ["b", "c"])).toThrow(/DB에만/);
    expect(() => pendingMigrations(local, [row("a", "1"), row("b", "2", false)], ["b", "c"])).toThrow(/끝나지 않은/);
  });
});

describe("what was on Preview is what goes live", () => {
  const ok = { source: S("a"), sourceInVercel: true, treeEqual: true, previewSha: S("a"), previewIsAncestor: true, filesSincePreview: [] as string[] | null };
  it("same commit, or only non-app files since", () => {
    expect(previewProblems(ok)).toEqual([]);
    expect(previewProblems({ ...ok, previewSha: S("b"), filesSincePreview: ["docs/x.md"] })).toEqual([]);
  });
  it("anything else stops the release", () => {
    for (const bad of [{ source: "" }, { sourceInVercel: false }, { treeEqual: false }, { previewSha: null as never }, { previewSha: S("b"), previewIsAncestor: false }, { previewSha: S("b"), filesSincePreview: ["src/app/page.tsx"] }, { previewSha: S("b"), filesSincePreview: null }]) {
      expect(previewProblems({ ...ok, ...bad })).not.toEqual([]);
    }
  });
});

describe("the approval gate itself is checked", () => {
  const env = { can_admins_bypass: false, deployment_branch_policy: { custom_branch_policies: true }, protection_rules: [{ type: "required_reviewers", reviewers: [{ reviewer: { login: "oyueo-mm" } }] }] };
  const branches = [{ name: "production", type: "branch" }];
  const opts = { reviewer: "oyueo-mm", needsReview: true };
  it("complete protection passes", () => {
    expect(gateProblems("production", env, branches, opts)).toEqual([]);
    expect(gateProblems("production-backup", { ...env, protection_rules: [] }, branches, { ...opts, needsReview: false })).toEqual([]);
  });
  it("a missing reviewer, an admin bypass, another branch or no environment stops it", () => {
    expect(gateProblems("production", null, [], opts)).not.toEqual([]);
    expect(gateProblems("production", { ...env, protection_rules: [] }, branches, opts)).not.toEqual([]);
    expect(gateProblems("production", { ...env, can_admins_bypass: true }, branches, opts)).not.toEqual([]);
    expect(gateProblems("production", { ...env, can_admins_bypass: undefined }, branches, opts)).not.toEqual([]);
    expect(gateProblems("production", { ...env, deployment_branch_policy: null }, branches, opts)).not.toEqual([]);
    expect(gateProblems("production", env, [...branches, { name: "claude/*" }], opts)).not.toEqual([]);
    expect(gateProblems("production", env, [{ name: "production", type: "tag" }], opts)).not.toEqual([]);
  });
});

describe("rollback target", () => {
  const d = (id: string, createdAt: number, state = "READY", target = "production") => ({ id, createdAt, state, target });
  it("is the newest allowed deployment older than the live one", () => {
    const list = [d("dpl_new", 9), d("dpl_live", 8), d("dpl_err", 7, "ERROR"), d("dpl_HbJbyTZFYnLLmBzLt7Bb1QCboNue", 6), d("dpl_ok", 5), d("dpl_old", 1)];
    expect(resolvePreviousTarget(list, "dpl_live", checkRollbackTarget)?.id).toBe("dpl_ok");
    expect(resolvePreviousTarget(list, "dpl_unknown", checkRollbackTarget)).toBeNull();
    expect(resolvePreviousTarget(list, undefined as never, checkRollbackTarget)).toBeNull();
  });
  it("the API client talks to one project only", async () => {
    const seen: string[] = [];
    const fetchFn = (async (u: URL, init: { method: string }) => { seen.push(`${init.method} ${u.host}${u.pathname}`); return new Response(JSON.stringify({ id: "dpl_1", url: "x.vercel.app", projectId: seen.length > 1 ? "prj_other" : "prj_A", target: "production", readyState: "READY" })); }) as unknown as typeof fetch;
    const api = vercelApi({ token: "t", orgId: "team_A", projectId: "prj_A", fetchFn });
    expect(await api.deployment("dpl_1")).toMatchObject({ id: "dpl_1", state: "READY" });
    await expect(api.deployment("dpl_1")).rejects.toThrow(/another project/);
    expect(() => api.rollback("dpl_1/../x")).toThrow();
    await api.rollback("dpl_1");
    expect(seen.at(-1)).toBe("POST api.vercel.com/v1/projects/prj_A/rollback/dpl_1");
    await expect(api.deployment("https://evil.example.com/x")).rejects.toThrow();
  });
});

describe("public check", () => {
  const html = `<!doctype html><html>${"x".repeat(1200)}</html>`;
  it("reads pages and the version strictly", () => {
    expect(pageResult("/", { status: 200, type: "text/html; charset=utf-8", body: html }).ok).toBe(true);
    expect(pageResult("/", { status: 200, type: "text/html", body: html.replace("x", "Application error") }).ok).toBe(false);
    expect(pageResult("/", { status: 500, type: "text/html", body: html }).ok).toBe(false);
    expect(pageResult("/", null).ok).toBe(false);
    const v = JSON.stringify({ deploymentId: "dpl_1", environment: "production", gitSha: S("a") });
    expect(versionResult(v, "dpl_1").ok).toBe(true);
    expect(versionResult(v, "dpl_2").ok).toBe(false);
    expect(versionResult(v.replace("production", "preview"), undefined).ok).toBe(false);
    expect(versionResult("<html>", undefined).ok).toBe(false);
  });
  it("retries before failing, and an open protected API fails", async () => {
    let n = 0;
    const fetchFn = (async (u: string) => {
      if (u.includes("/api/version")) return new Response(JSON.stringify({ deploymentId: "dpl_1", environment: "production", gitSha: S("a") }));
      if (u.includes("/api/")) return new Response("{}", { status: 200 });
      return n++ === 0 ? new Response("", { status: 503 }) : new Response(html, { headers: { "content-type": "text/html" } });
    }) as unknown as typeof fetch;
    const r = await check({ waitMs: 0, fetchFn });
    expect(r.filter((x) => !x.ok).map((x) => x.name)).toEqual(["/api/notifications", "/api/notifications/unread-count"]);
  });
});

describe("watch", () => {
  const now = Date.parse("2027-01-10T00:00:00Z"), ago = (h: number) => new Date(now - h * 3600_000).toISOString();
  const base = { now, health: [{ name: "/", ok: true, detail: "200" }], lastBackupAt: ago(5), lastBackupAttemptAt: ago(5), backupRunning: false, liveSha: S("a"), productionSha: S("a"), productionMergedAt: null, liveContainsProduction: false };
  it("quiet when all is well", () => expect(watchPlan(base)).toEqual({ startBackup: false, alerts: [] }));
  it("starts the backup when due, never twice, and waits after a failed attempt", () => {
    expect(watchPlan({ ...base, lastBackupAt: ago(21), lastBackupAttemptAt: ago(21) }).startBackup).toBe(true);
    expect(watchPlan({ ...base, lastBackupAt: ago(21), lastBackupAttemptAt: ago(21), backupRunning: true }).startBackup).toBe(false);
    expect(watchPlan({ ...base, lastBackupAt: ago(21), lastBackupAttemptAt: ago(1) }).startBackup).toBe(false);
    expect(watchPlan({ ...base, lastBackupAt: null, lastBackupAttemptAt: null })).toMatchObject({ startBackup: true, alerts: [{ key: "backup:stale" }] });
  });
  it("alerts on a stale backup, a failed page and a release that is not live", () => {
    const p = watchPlan({ ...base, lastBackupAt: ago(31), health: [{ name: "/", ok: false, detail: "HTTP 500" }], productionSha: S("b"), productionMergedAt: ago(7) });
    expect(p.alerts.map((a) => a.key)).toEqual(["health:/", "backup:stale", "release:not-live"]);
    expect(watchPlan({ ...base, productionSha: S("b"), productionMergedAt: ago(7), liveContainsProduction: true }).alerts).toEqual([]);
  });
  it("one issue: opened once, commented on only when something changed, closed when well", () => {
    const alerts = [{ key: "b", text: "t" }, { key: "a", text: "t" }];
    expect(issueAction(null, alerts)).toBe("open");
    expect(issueAction({ number: 1, keys: "a,b" }, alerts)).toBe("none");
    expect(issueAction({ number: 1, keys: "a" }, alerts)).toBe("comment");
    expect(issueAction({ number: 1, keys: "a" }, [])).toBe("close");
    expect(issueAction(null, [])).toBe("none");
    expect(alertBody(alerts, "u")).toContain("keys=a,b -->");
  });
});

describe("release PR", () => {
  const b = (name: string, o = {}) => ({ name, sha: S("a"), onVercel: true, inProduction: false, hasPr: false, ...o });
  it("takes the newest eligible release branch", () => {
    expect(pickBranch([b("claude/release-2027-01-02"), b("claude/release-2027-01-10"), b("claude/release-2027-01-10-2"), b("claude/other")])?.name).toBe("claude/release-2027-01-10-2");
    expect(pickBranch([b("claude/release-2027-01-02", { onVercel: false }), b("claude/release-2027-01-03", { inProduction: true }), b("claude/release-2027-01-04", { hasPr: true })])).toBeNull();
  });
  it("the body names what is approved", () => {
    const body = releaseBody({ branch: "claude/release-2027-01-02", sha: S("a"), prs: [{ number: 5, title: "제목" }], migrations: ["m1"], safety: { problems: [], notes: [] }, live: { deploymentId: "dpl_1", gitSha: S("b") } });
    expect(body).toMatch(/#5 제목/);
    expect(body).toMatch(/production-db\(마이그레이션\) → production\(배포\)/);
    expect(body).toMatch(/dpl_1/);
  });
});

describe("workflow wiring", () => {
  type Job = { if?: string; environment?: string; needs?: string | string[]; permissions?: Record<string, string>; steps: { uses?: string; run?: string; env?: Record<string, string>; with?: Record<string, string> }[] };
  const load = (f: string) => { const text = readFileSync(`.github/workflows/${f}`, "utf8"); return { text, y: yaml.load(text) as { jobs: Record<string, Job> } }; };
  const secretsOf = (j: Job) => new Set([...JSON.stringify(j).matchAll(/secrets\.([A-Z0-9_]+)/g)].map((m) => m[1]));
  const files = ["deploy-production.yml", "rollback-production.yml", "production-backup.yml", "production-watch.yml", "release-pr.yml"];

  it("every credential sits in exactly one environment's job", () => {
    const d = load("deploy-production.yml").y.jobs;
    expect(secretsOf(d.plan)).toEqual(new Set());
    expect(d.plan.environment).toBeUndefined();
    expect([d.backup.environment, d.migrate.environment, d.deploy.environment]).toEqual(["production-backup", "production-db", "production"]);
    expect(secretsOf(d.migrate)).toEqual(new Set(["PRODUCTION_DIRECT_URL"]));
    expect(secretsOf(d.deploy)).toEqual(new Set(["VERCEL_TOKEN", "PRODUCTION_DB_GATE_URL"]));
    expect(secretsOf(load("production-watch.yml").y.jobs.watch)).toEqual(new Set());
    expect(secretsOf(load("release-pr.yml").y.jobs.open)).toEqual(new Set(["MJU_AUTOMERGE_APP_KEY"]));
  });
  it("jobs with Production credentials run only on the production branch", () => {
    for (const f of ["production-backup.yml", "rollback-production.yml"]) for (const j of Object.values(load(f).y.jobs)) expect(j.if).toContain("github.ref == 'refs/heads/production'");
    expect(load("deploy-production.yml").y.jobs.plan.if).toContain("github.ref == 'refs/heads/production'");
  });
  it("dormant until the owner's switch", () => {
    expect(load("deploy-production.yml").y.jobs.plan.if).toContain("vars.MJU_PRODUCTION_OPS == 'on'");
    for (const j of ["backup", "migrate", "deploy"]) expect(load("deploy-production.yml").y.jobs[j].if).toContain("needs.plan.outputs.deploy == 'true'");
    for (const f of ["production-backup.yml", "production-watch.yml", "release-pr.yml"]) for (const j of Object.values(load(f).y.jobs)) expect(j.if).toContain("vars.MJU_PRODUCTION_OPS == 'on'");
  });
  it("deploy needs a verified backup and, with migrations, a successful migration", () => {
    const j = load("deploy-production.yml").y.jobs;
    expect(j.migrate.needs).toEqual(["plan", "backup"]);
    expect(j.deploy.needs).toEqual(["plan", "backup", "migrate"]);
    expect(j.deploy.if).toContain("needs.backup.result == 'success'");
    expect(j.deploy.if).toContain("needs.migrate.result == 'skipped' && needs.plan.outputs.migrations == ''");
  });
  it("no pull_request trigger near a credential, no secret on a run line, no write permission beyond the watch", () => {
    for (const f of files) {
      const { text, y } = load(f);
      expect(text.replace(/^\s*#.*$/gm, "")).not.toMatch(/pull_request/);
      for (const j of Object.values(y.jobs)) for (const s of j.steps) expect(s.run ?? "").not.toMatch(/\$\{\{\s*(secrets|inputs|needs)\./);
      const writes = Object.values(y.jobs).flatMap((j) => Object.entries(j.permissions ?? {}).filter(([, v]) => v === "write").map(([k]) => k)).sort();
      expect(writes).toEqual(f === "production-watch.yml" ? ["actions", "issues"] : []);
    }
    expect(secretsOf(load("production-backup-selftest.yml").y.jobs.selftest)).toEqual(new Set());
  });
  it("the shared backup action hands each credential to one step only", () => {
    const a = yaml.load(readFileSync(".github/actions/production-backup/action.yml", "utf8")) as { runs: { steps: { name: string; run?: string; env?: Record<string, string> }[] } };
    const steps = a.runs.steps.filter((s) => s.name !== "Settings present");
    const users = (input: string) => steps.filter((s) => JSON.stringify(s.env ?? {}).includes(`inputs.${input} `)).map((s) => s.name);
    expect(users("database-url")).toHaveLength(1);
    expect(users("s3-secret-access-key")).toEqual(users("database-url"));
    expect(users("store-token")).toEqual(["Store, read back, prune"]);
    for (const s of a.runs.steps) expect(s.run ?? "").not.toMatch(/\$\{\{/);
    expect(a.runs.steps.at(-1)?.run).toMatch(/rm -rf/);
  });
});
