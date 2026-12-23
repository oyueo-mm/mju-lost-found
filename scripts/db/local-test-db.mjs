#!/usr/bin/env node
// Local, throw-away test database for agents and developers (docs/operations/PREVIEW-ISOLATION.md 6장).
//
//   node scripts/db/local-test-db.mjs run [--reset] -- <command...>
//       start the local database, apply every migration, run <command> with
//       DATABASE_URL / DIRECT_URL pointing at it, then stop. Exit code = the command's.
//   node scripts/db/local-test-db.mjs up [--reset]
//       same, but keep serving until Ctrl+C / SIGTERM (run it in the background).
//   node scripts/db/local-test-db.mjs reset
//       delete the local data directory.
//   node scripts/db/local-test-db.mjs url
//       print the connection URL (no secret: fixed local credentials).
//
// Why this exists: creating a scratch Postgres by hand (initdb, pg_ctl, psql -c,
// inline env + prisma) asked for permission several times per session, and the
// system Postgres in the cloud image has no pgvector. This is ONE reviewed
// command with fixed, non-negotiable boundaries:
//   * engine: PGlite (in-process Postgres 17 + pgvector, from the lockfile via prisma);
//   * listens on 127.0.0.1 only, port MJU_LOCAL_DB_PORT (default 54329, 1024-65535);
//   * data lives in <repo>/.local-db/pglite only (gitignored), `reset` deletes nothing else;
//   * the URL it hands out is always postgresql://postgres:postgres@127.0.0.1:<port>/postgres,
//     which src/lib/db/accessPolicy.mjs classifies as "local" -- inherited DATABASE_URL /
//     DIRECT_URL values are replaced, never used, so a Preview/Production URL cannot leak in;
//   * no network, no secrets, no Supabase project is touched;
//   * `run` starts only node, npm, npx or psql (RUN_COMMANDS);
//   * every start writes a fresh random token into the database it serves
//     (mju_local_test.instance) and hands the same token to the child as
//     MJU_LOCAL_TEST_DB_TOKEN. Scripts that WRITE call assertLocalTestDatabase(db)
//     before their first write: "localhost" alone is not proof, since a localhost
//     tunnel can lead to a remote database, but only the database this launcher
//     started holds this run's token.
// The Supabase-only objects that migrations reference (extensions / realtime schemas,
// realtime.topic(), anon / authenticated / service_role roles) are created as empty
// stand-ins first (SUPABASE_SHIM_SQL). They imitate names, not Supabase behaviour:
// Realtime authorization, Storage and Auth are NOT emulated here.
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, rmSync } from "node:fs";
import { devNull } from "node:os";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
export const DATA_DIR = join(ROOT, ".local-db", "pglite");
export const HOST = "127.0.0.1";
export const DEFAULT_PORT = 54329;
/** What `run` may start: test and script runners and the psql client, nothing else. */
export const RUN_COMMANDS = ["node", "npm", "npx", "psql"];

export const SUPABASE_SHIM_SQL = `
CREATE SCHEMA IF NOT EXISTS extensions;
CREATE SCHEMA IF NOT EXISTS realtime;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN CREATE ROLE anon NOLOGIN; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN CREATE ROLE authenticated NOLOGIN; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN CREATE ROLE service_role NOLOGIN; END IF;
END $$;
CREATE TABLE IF NOT EXISTS realtime.messages (
  id bigserial PRIMARY KEY,
  topic text NOT NULL,
  extension text NOT NULL,
  payload jsonb,
  event text,
  private boolean DEFAULT false,
  inserted_at timestamp NOT NULL DEFAULT now(),
  updated_at timestamp NOT NULL DEFAULT now()
);
ALTER TABLE realtime.messages ENABLE ROW LEVEL SECURITY;
CREATE OR REPLACE FUNCTION realtime.topic() RETURNS text LANGUAGE sql STABLE
  AS $fn$ SELECT nullif(current_setting('realtime.topic', true), '')::text $fn$;
-- Supabase's default search_path includes "extensions" (where pgvector lives).
-- PGlite serves every socket client from ONE backend session, so the session
-- setting is what clients see; it is re-applied on every start.
SET search_path = "$user", public, extensions;
`;

/** @param {Record<string, string | undefined>} env */
export function localPort(env = process.env) {
  const raw = env.MJU_LOCAL_DB_PORT ?? String(DEFAULT_PORT);
  if (!/^\d{4,5}$/.test(raw) || Number(raw) < 1024 || Number(raw) > 65535) {
    throw new Error("MJU_LOCAL_DB_PORT must be a number between 1024 and 65535");
  }
  return Number(raw);
}

/** Socket clients allowed at once (default 1). A running `next start` keeps a pg pool of
 * several connections, so the release E2E check (scripts/e2e/release-check.mjs) asks for
 * more. PGlite still has ONE backend session: statements from different connections are
 * queued one at a time, but two clients' transactions can interleave -- fine for a
 * low-concurrency browser test, not a concurrency test.
 * @param {Record<string, string | undefined>} env */
export function localMaxConnections(env = process.env) {
  const raw = env.MJU_LOCAL_DB_MAX_CONNECTIONS ?? "1";
  if (!/^\d{1,2}$/.test(raw) || Number(raw) < 1 || Number(raw) > 32) throw new Error("MJU_LOCAL_DB_MAX_CONNECTIONS must be 1-32");
  return Number(raw);
}

/** @param {number} port */
export function localUrl(port) {
  return `postgresql://postgres:postgres@${HOST}:${port}/postgres?sslmode=disable`;
}

/** Child environment: inherited DB settings are dropped, the local URL is the only one. @param {Record<string, string | undefined>} env @param {number} port @param {string} [token] this run's marker token */
export function childEnv(env, port, token) {
  const out = { ...env };
  for (const key of Object.keys(out)) {
    // Every libpq variable (PG*: PGHOSTADDR, PGPASSFILE, PGSERVICEFILE, PGSSL*, PGOPTIONS, PGSYSCONFDIR, …) goes, not only
    // the common ones: psql and other libpq clients read them, and an inherited PGHOSTADDR sent `run -- psql` to a remote host.
    if (/^(DATABASE_URL|DIRECT_URL|PREVIEW_DATABASE_URL|PREVIEW_DIRECT_URL|PRODUCTION_DB_GATE_URL|POSTGRES_[A-Z_]*|PG[A-Z_]*|PSQLRC|MJU_DB_OPERATION|MJU_DB_APPROVAL_REFERENCE|MJU_LOCAL_TEST_DB_TOKEN)$/.test(key)) delete out[key];
  }
  out.DATABASE_URL = localUrl(port);
  out.DIRECT_URL = localUrl(port);
  // libpq clients (psql) do not read DATABASE_URL: point them at this local server explicitly, so a bare `psql` reaches
  // PGlite and never the default socket (a real local Postgres) or a ~/.pgpass / service entry. No psqlrc either.
  Object.assign(out, { PGHOST: HOST, PGPORT: String(port), PGUSER: "postgres", PGPASSWORD: "postgres", PGDATABASE: "postgres", PGSSLMODE: "disable", PSQLRC: devNull });
  out.MJU_LOCAL_TEST_DB = "1";
  if (token) out.MJU_LOCAL_TEST_DB_TOKEN = token;
  return out;
}

export const MARKER_TABLE = "mju_local_test.instance";
const TOKEN_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** Writes this run's token into the served database (replacing an older run's). @param {{ exec: (sql: string) => Promise<unknown>, query: (sql: string, params?: unknown[]) => Promise<unknown> }} db @param {string} token */
export async function stampLocalTestDatabase(db, token) {
  if (!TOKEN_RE.test(token)) throw new Error("bad local test DB token");
  await db.exec(`CREATE SCHEMA IF NOT EXISTS mju_local_test; CREATE TABLE IF NOT EXISTS ${MARKER_TABLE} (token text NOT NULL); DELETE FROM ${MARKER_TABLE};`);
  await db.query(`INSERT INTO ${MARKER_TABLE} (token) VALUES ($1)`, [token]);
}

/**
 * Throws unless `db` (a connected pg client) is the database that THIS run of local-test-db started:
 * MJU_LOCAL_TEST_DB=1, a well-formed MJU_LOCAL_TEST_DB_TOKEN, and exactly that token in the marker table.
 * A remote database behind a localhost tunnel has no such row (or another run's), so it is refused before any write.
 * @param {{ query: (sql: string) => Promise<{ rows: Array<{ token?: unknown }> }> }} db @param {Record<string, string | undefined>} [env]
 */
export async function assertLocalTestDatabase(db, env = process.env) {
  const token = env.MJU_LOCAL_TEST_DB_TOKEN ?? "";
  if (env.MJU_LOCAL_TEST_DB !== "1" || !TOKEN_RE.test(token)) {
    throw new Error("not started by scripts/db/local-test-db.mjs (no run token): refusing to write");
  }
  let rows;
  try {
    ({ rows } = await db.query(`SELECT token FROM ${MARKER_TABLE}`));
  } catch {
    throw new Error("connected database has no local-test-db marker: refusing to write (is DATABASE_URL a tunnel to another database?)");
  }
  if (rows.length !== 1 || rows[0].token !== token) {
    throw new Error("connected database is not the one this local-test-db run started: refusing to write");
  }
}

/** Parse argv. Throws on anything unknown so a typo never does something else. @param {string[]} argv */
export function parseArgs(argv) {
  const [command, ...rest] = argv;
  if (!["run", "up", "reset", "url"].includes(command ?? "")) throw new Error("usage: local-test-db.mjs run [--reset] -- <command...> | up [--reset] | reset | url");
  const dash = rest.indexOf("--");
  const flags = dash === -1 ? rest : rest.slice(0, dash);
  const commandArgs = dash === -1 ? [] : rest.slice(dash + 1);
  for (const f of flags) if (f !== "--reset") throw new Error(`unknown option: ${f}`);
  if (command === "run" && commandArgs.length === 0) throw new Error("run needs a command after --");
  if (command === "run" && !RUN_COMMANDS.includes(commandArgs[0])) throw new Error(`run accepts only ${RUN_COMMANDS.join(", ")} (got ${commandArgs[0]})`);
  if (command !== "run" && commandArgs.length) throw new Error(`${command} takes no command`);
  return { command, reset: flags.includes("--reset"), commandArgs };
}

function removeDataDir() {
  // only ever the fixed directory under the repository
  const rel = relative(ROOT, DATA_DIR);
  if (rel.startsWith("..") || !rel.startsWith(`.local-db${sep}`)) throw new Error("refusing to delete outside .local-db");
  rmSync(DATA_DIR, { recursive: true, force: true });
}

async function start(port) {
  let PGlite, vector, PGLiteSocketServer;
  try {
    ({ PGlite } = await import("@electric-sql/pglite"));
    ({ vector } = await import("@electric-sql/pglite/vector"));
    ({ PGLiteSocketServer } = await import("@electric-sql/pglite-socket"));
  } catch {
    throw new Error("PGlite is not installed (it comes with prisma from package-lock.json): run `npm ci` first");
  }
  mkdirSync(dirname(DATA_DIR), { recursive: true });
  const db = await PGlite.create({ dataDir: DATA_DIR, extensions: { vector } });
  await db.exec(SUPABASE_SHIM_SQL);
  const server = new PGLiteSocketServer({ db, host: HOST, port, maxConnections: localMaxConnections() });
  await server.start();
  return { db, server };
}

// Always asynchronous: the database runs in THIS process, so a blocking
// spawnSync would stop it from answering its own client.
/** @param {string} cmd @param {string[]} args @param {Record<string, string | undefined>} env @returns {Promise<number>} */
function runChild(cmd, args, env) {
  return new Promise((done) => {
    const child = spawn(cmd, args, { cwd: ROOT, env, stdio: "inherit" });
    child.on("error", (e) => { console.error(`could not start ${cmd}: ${e.message}`); done(127); });
    child.on("exit", (c, signal) => done(c ?? (signal ? 1 : 0)));
  });
}

function migrate(env) {
  const prisma = join(ROOT, "node_modules", "prisma", "build", "index.js");
  return runChild(process.execPath, [prisma, "migrate", "deploy", "--config", "prisma7.config.ts"], env);
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const port = localPort();
  if (args.command === "url") { console.log(localUrl(port)); return 0; }
  if (args.command === "reset" || args.reset) { removeDataDir(); console.log("local test DB data removed (.local-db/pglite)"); }
  if (args.command === "reset") return 0;

  const { db, server } = await start(port);
  const stop = async () => { await server.stop().catch(() => {}); await db.close().catch(() => {}); };
  const token = randomUUID();
  await stampLocalTestDatabase(db, token);
  const env = childEnv(process.env, port, token);
  console.log(`local test DB on ${HOST}:${port} (${existsSync(DATA_DIR) ? ".local-db/pglite" : "new"}); applying migrations`);
  const migrated = await migrate(env);
  if (migrated !== 0) { await stop(); console.error("migrations failed on the local test DB; use --reset to start clean"); return migrated; }

  if (args.command === "up") {
    console.log(`ready: DATABASE_URL=${localUrl(port)}  (Ctrl+C to stop)`);
    await new Promise((done) => { process.once("SIGINT", done); process.once("SIGTERM", done); });
    await stop();
    return 0;
  }
  const [cmd, ...cmdArgs] = args.commandArgs;
  const code = await runChild(cmd, cmdArgs, env);
  await stop();
  return code;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().then((code) => { process.exitCode = code; }, (e) => { console.error(e instanceof Error ? e.message : e); process.exitCode = 1; });
}
