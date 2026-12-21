#!/usr/bin/env node
// Applies the migrations of an approved release to Production, and nothing else (PRODUCTION-OPS.md 2장).
//
//   node scripts/db/approved-operation.mjs --confirm-production --approval-reference <REF> -- \
//     scripts/deployments/release-migrate.mjs <status|apply> <migration name> ...
//
// Refuses when a migration outside the list is pending (listed ones may already be applied), unless every applied one matches this
// checkout, and no unfinished row exists. After `prisma migrate deploy` it re-reads the history and checks that every
// public table still has RLS on and that no new table is readable by anon / authenticated. Job `migrate` of
// deploy-production.yml, after the owner approved environment production-db and a fresh backup was restore-verified.
// The log is public: names of migrations and tables (both in the repository) and verdicts only.
import "../db/install-guard.mjs";
import { Client } from "pg";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

import { assertDatabaseEnvironment } from "../../src/lib/db/accessPolicy.mjs";
import { pgConfig } from "../db/pgConfig.mjs";
import { MIGRATION_NAME, pendingMigrations } from "./releasePolicy.mjs";

const [action, ...names] = process.argv.slice(2);
if (!["status", "apply"].includes(action) || !names.length || names.some((n) => !MIGRATION_NAME.test(n))) {
  console.error("usage: release-migrate.mjs status|apply <migration name> ...");
  process.exit(2);
}
const target = assertDatabaseEnvironment(process.env, { usage: "operation" });
if (target !== "production" && !(target === "local" && process.env.MJU_BACKUP_SELFTEST === "1")) throw new Error("Production only");

const local = Object.fromEntries(readdirSync("prisma/migrations", { withFileTypes: true }).filter((d) => d.isDirectory())
  .map((d) => [d.name, createHash("sha256").update(readFileSync(`prisma/migrations/${d.name}/migration.sql`)).digest("hex")]));
const db = new Client(pgConfig(process.env.DIRECT_URL, { connectionTimeoutMillis: 15_000 }));

async function read(sql) {
  await db.query("BEGIN READ ONLY");
  try { return (await db.query(sql)).rows; } finally { await db.query("ROLLBACK"); }
}
const history = () => read(`SELECT migration_name, checksum, finished_at IS NOT NULL AS applied, rolled_back_at IS NOT NULL AS rolled_back FROM _prisma_migrations`);
/** Public tables with RLS off, or with any privilege for PUBLIC / anon / authenticated. */
const exposed = async () => new Set((await read(`SELECT c.relname AS t FROM pg_class c WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r', 'p')
  AND (NOT c.relrowsecurity OR EXISTS (SELECT 1 FROM aclexplode(c.relacl) a WHERE a.grantee = 0 OR a.grantee IN (SELECT oid FROM pg_roles WHERE rolname IN ('anon', 'authenticated'))))`)).map((r) => r.t));

try {
  await db.connect();
  const pending = pendingMigrations(local, await history(), names);
  console.log(`대기 마이그레이션: ${pending.length ? pending.join(", ") : "없음(이미 적용됨)"}`);
  if (action === "apply" && pending.length) {
    const before = await exposed();
    const r = spawnSync(process.execPath, ["--import", new URL("../db/install-guard.mjs", import.meta.url).href, resolve("node_modules/prisma/build/index.js"), "migrate", "deploy", "--config", resolve("prisma7.config.ts")],
      { env: { ...process.env, PGOPTIONS: "-c lock_timeout=5000 -c statement_timeout=120000" }, encoding: "utf8", timeout: 300_000, maxBuffer: 4 << 20 });
    if (r.status !== 0 || r.error) throw new Error("prisma migrate deploy 실패: 재시도 전에 _prisma_migrations를 확인하세요(상세 로그는 공개하지 않음)");
    if (pendingMigrations(local, await history(), names).length) throw new Error("적용 뒤에도 대기 마이그레이션이 남음");
    const opened = [...(await exposed())].filter((t) => !before.has(t));
    if (opened.length) throw new Error(`RLS 또는 클라이언트 권한이 잘못된 새 표: ${opened.join(", ")}`);
    console.log(`적용·확인 완료: ${pending.length}건, 새로 노출된 표 없음`);
  }
} catch (error) {
  // our messages are plain Errors without a code; a driver error shows only its code
  console.error(`::error::${error?.code ? `DB 오류 ${String(error.code).slice(0, 40)}` : String(error?.message).split("\n")[0]}`);
  process.exitCode = 1;
} finally {
  await db.end().catch(() => {});
}
