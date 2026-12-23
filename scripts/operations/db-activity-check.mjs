// Read-only pre-migration check (owner runbook 2026-12-23 단계 5): transactions
// open longer than 10 s, plus connection counts by state. No query text beyond
// the first 80 characters, no user names beyond the database role.
//   node scripts/db/approved-operation.mjs --confirm-production --approval-reference <REF> -- scripts/operations/db-activity-check.mjs
import "../db/install-guard.mjs";
import { Client } from "pg";
import { assertDatabaseEnvironment } from "../../src/lib/db/accessPolicy.mjs";
import { pgConfig } from "../db/pgConfig.mjs";

const target = assertDatabaseEnvironment(process.env, { usage: "operation" });
const db = new Client(pgConfig(process.env.DIRECT_URL, { connectionTimeoutMillis: 15000 }));
try {
  await db.connect();
  await db.query("BEGIN READ ONLY");
  const longTx = (await db.query(`select pid, backend_type, usename, state, extract(epoch from now() - xact_start)::int as open_for_s, left(query, 80) as query
    from pg_stat_activity
    where datname = current_database() and xact_start is not null and pid <> pg_backend_pid()
      and now() - xact_start > interval '10 seconds'
    order by xact_start`)).rows;
  const conns = (await db.query(`select coalesce(state, 'none') as state, count(*)::int as n from pg_stat_activity where datname = current_database() and pid <> pg_backend_pid() group by 1 order by 1`)).rows;
  const max = (await db.query(`select setting::int as max from pg_settings where name = 'max_connections'`)).rows[0].max;
  await db.query("ROLLBACK");
  console.log(JSON.stringify({ target, readOnly: true, at: new Date().toISOString(), longTransactions: longTx.length, longTx, connections: conns, maxConnections: max }, null, 1));
} catch (error) {
  await db.query("ROLLBACK").catch(() => {});
  console.error("activity check failed:", error.code ?? error.name);
  process.exitCode = 1;
} finally {
  await db.end().catch(() => {});
}
