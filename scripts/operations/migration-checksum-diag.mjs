// Read-only: for every applied _prisma_migrations row, which line-ending form
// of this checkout's committed migration.sql produced the recorded checksum.
// Prints names and "lf" | "crlf" | "none" only. Writes nothing.
//   node scripts/db/approved-operation.mjs --confirm-production --approval-reference <REF> -- scripts/operations/migration-checksum-diag.mjs
import "../db/install-guard.mjs";
import { Client } from "pg";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { assertDatabaseEnvironment } from "../../src/lib/db/accessPolicy.mjs";
import { pgConfig } from "../db/pgConfig.mjs";

const target = assertDatabaseEnvironment(process.env, { usage: "operation" });
const sha = (b) => createHash("sha256").update(b).digest("hex");
const db = new Client(pgConfig(process.env.DIRECT_URL, { connectionTimeoutMillis: 15000 }));
try {
  await db.connect();
  await db.query("BEGIN READ ONLY");
  const rows = (await db.query(`SELECT migration_name, checksum, finished_at IS NOT NULL AS applied, rolled_back_at IS NOT NULL AS rolled_back FROM _prisma_migrations ORDER BY started_at`)).rows;
  await db.query("ROLLBACK");
  const out = [];
  for (const r of rows) {
    const p = `prisma/migrations/${r.migration_name}/migration.sql`;
    if (!existsSync(p)) { out.push([r.migration_name, "missing-locally", r.applied, r.rolled_back]); continue; }
    const lf = readFileSync(p, "utf8").replace(/\r\n/g, "\n");
    const crlf = lf.replace(/\n/g, "\r\n");
    const match = r.checksum === sha(lf) ? "lf" : r.checksum === sha(crlf) ? "crlf" : "none";
    out.push([r.migration_name, match, r.applied, r.rolled_back]);
  }
  const count = (m) => out.filter((x) => x[1] === m).length;
  console.log(JSON.stringify({ target, readOnly: true, rows: out.length, lf: count("lf"), crlf: count("crlf"), none: count("none"), missing: count("missing-locally"), detail: out }, null, 1));
} catch (error) {
  await db.query("ROLLBACK").catch(() => {});
  console.error("diag failed:", error.code ?? error.name);
  process.exitCode = 1;
} finally {
  await db.end().catch(() => {});
}
