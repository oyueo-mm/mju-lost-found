// 2026-12 release (단계 5 + M-3 키워드 알림 기간): its three additive migrations, and nothing else.
//   status   read-only: pending/unresolved migrations, expected columns/tables, RLS and client grants
//   migrate  prisma migrate deploy. Refuses unless EXACTLY the approved list is pending, history
//            checksums match this checkout, and no unfinished row exists. Verifies afterwards.
// Without --apply nothing is written. Production only through the launcher:
//   node scripts/db/approved-operation.mjs --confirm-production --approval-reference <REF> -- scripts/operations/release-stage5.mjs status
//   ... release-stage5.mjs migrate --apply --confirm-production
// Order (docs/operations/release-2026-12-23.md): backup + restore check -> status -> Preview already
// holds the same migrations -> migrate --apply -> status -> app deploy.
import "../db/install-guard.mjs";
import { Client } from "pg";
import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { assertDatabaseEnvironment } from "../../src/lib/db/accessPolicy.mjs";
import { pgConfig } from "../db/pgConfig.mjs";
import { checkMigrationState, EXPECTED_COLUMNS, EXPECTED_TABLES, RELEASE_MIGRATIONS } from "./release-stage5-policy.mjs";

const [action, ...flags] = process.argv.slice(2);
if (!["status", "migrate"].includes(action)) throw new Error("Usage: release-stage5.mjs status|migrate [--apply --confirm-<target>]");
const target = assertDatabaseEnvironment(process.env, { usage: "operation" });
if (!["preview", "production"].includes(target)) throw new Error("Hosted target required");
const apply = flags.includes("--apply");
if (flags.some((f) => f !== "--apply" && f !== `--confirm-${target}`)) throw new Error("Unexpected option");
if (apply && !flags.includes(`--confirm-${target}`)) throw new Error("Target confirmation required");
if (action === "status" && apply) throw new Error("status never writes");
const local = Object.fromEntries(readdirSync("prisma/migrations", { withFileTypes: true }).filter((d) => d.isDirectory())
  .map((d) => [d.name, createHash("sha256").update(readFileSync(`prisma/migrations/${d.name}/migration.sql`)).digest("hex")]));
const db = new Client(pgConfig(process.env.DIRECT_URL, { connectionTimeoutMillis: 15000 }));

async function rows() {
  await db.query("BEGIN READ ONLY");
  const r = (await db.query(`SELECT migration_name, checksum, finished_at IS NOT NULL AS applied, rolled_back_at IS NOT NULL AS rolled_back FROM _prisma_migrations`)).rows;
  await db.query("ROLLBACK");
  return r;
}
async function schemaState() {
  await db.query("BEGIN READ ONLY");
  const cols = (await db.query(`SELECT table_name, column_name FROM information_schema.columns WHERE table_schema = 'public'`)).rows;
  const have = new Set(cols.map((c) => `${c.table_name}.${c.column_name}`));
  const missingColumns = EXPECTED_COLUMNS.filter(([t, c]) => !have.has(`${t}.${c}`)).map((x) => x.join("."));
  const tables = [];
  for (const t of EXPECTED_TABLES) {
    const e = (await db.query(`SELECT to_regclass($1) IS NOT NULL AS e`, [`public."${t}"`])).rows[0].e;
    if (!e) { tables.push({ table: t, exists: false }); continue; }
    const rls = (await db.query(`SELECT relrowsecurity AS rls FROM pg_class WHERE oid = $1::regclass`, [`public."${t}"`])).rows[0].rls;
    const grants = (await db.query(`SELECT a.grantee::regrole::text AS grantee FROM pg_class c, aclexplode(c.relacl) a WHERE c.oid = $1::regclass AND (a.grantee = 0 OR a.grantee IN (SELECT oid FROM pg_roles WHERE rolname IN ('anon', 'authenticated')))`, [`public."${t}"`])).rows;
    tables.push({ table: t, exists: true, rls, clientGrants: grants.map((g) => g.grantee) });
  }
  await db.query("ROLLBACK");
  const ok = !missingColumns.length && tables.every((t) => t.exists && t.rls && !t.clientGrants.length);
  return { missingColumns, tables, ok };
}

try {
  await db.connect();
  if (action === "status") {
    let pending = null, problem = null;
    try { pending = checkMigrationState(local, await rows()); } catch (e) { problem = e.message; }
    console.log(JSON.stringify({ target, expected: RELEASE_MIGRATIONS, pending, problem, schema: await schemaState() }, null, 1));
  } else {
    const before = checkMigrationState(local, await rows()); // throws unless exactly the approved list is pending
    console.log(JSON.stringify({ target, apply, pending: before }));
    if (apply) {
      const r = spawnSync(process.execPath, ["--import", new URL("../db/install-guard.mjs", import.meta.url).href, resolve("node_modules/prisma/build/index.js"), "migrate", "deploy", "--config", resolve("prisma7.config.ts")], { env: { ...process.env, PGOPTIONS: "-c lock_timeout=5000 -c statement_timeout=60000" }, encoding: "utf8", timeout: 120000, maxBuffer: 4 * 1024 * 1024, windowsHide: true });
      if (r.status !== 0 || r.error) throw new Error("migration failed; inspect _prisma_migrations before any retry (diagnostics suppressed)");
      const after = await schemaState();
      const left = (await rows()).filter((x) => !x.applied && !x.rolled_back);
      console.log(JSON.stringify({ target, after, unfinished: left.length }));
      if (left.length || !after.ok) throw new Error("migration incomplete or schema not as expected");
    }
  }
} catch (error) {
  await db.query("ROLLBACK").catch(() => {});
  console.error("stage5 release operation stopped:", error.message);
  process.exitCode = 1;
} finally {
  await db.end().catch(() => {});
}
