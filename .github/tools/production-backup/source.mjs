// Read-only copy of Production (public schema + every Storage object) for the cloud backup
// (docs/operations/PRODUCTION-OPS.md 3장). Runs in .github/workflows, never on a developer machine.
//
// Same procedure as scripts/backup/backup.mjs (the laptop backup) and the same helpers, with two differences:
//   * the database role is backup_reader (read-only, no Supabase-internal schemas), so there is no db/full.dump;
//     the owner role is refused by construction;
//   * Storage is read with the Storage-only S3 key. The service_role key is never given to a workflow.
// The repository is public and so are its Actions logs: only fixed words, table counts and OK/failed are printed,
// never row counts, names or database messages.
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { withBackupSnapshot } from "../../../scripts/backup/snapshot.mjs";
import { assertSnapshotBytes, assertSnapshotObjects } from "../../../scripts/backup/storage-snapshot.mjs";
import { assertRealtimeAuthorization, captureRealtimeAuthorization, realtimeRebuildSql } from "../../../scripts/backup/realtime-authorization.mjs";

const ROOT = fileURLToPath(new URL("../../../", import.meta.url));
const CA_FILE = path.join(ROOT, "certs/supabase-prod-ca-2021.crt");
export const PRODUCTION_REF = "tmifqtyxojtuoejxjrng";
const LOCAL = new Set(["127.0.0.1", "localhost"]);

/**
 * Pure. Where the backup reads from. Production with backup_reader over the Supabase session pooler (5432), or, only with
 * MJU_BACKUP_SELFTEST=1, a local scratch database (production-backup-selftest.yml).
 * @param {Record<string, string | undefined>} env
 */
export function sourceFromEnv(env) {
  let url;
  try { url = new URL(env.BACKUP_DATABASE_URL ?? ""); } catch { throw new Error("BACKUP_DATABASE_URL is missing or not a URL"); }
  if (!["postgres:", "postgresql:"].includes(url.protocol)) throw new Error("BACKUP_DATABASE_URL is not a PostgreSQL URL");
  const user = decodeURIComponent(url.username);
  const local = LOCAL.has(url.hostname);
  if (local) {
    if (env.MJU_BACKUP_SELFTEST !== "1") throw new Error("a local database is accepted only in the self-test");
  } else {
    if (env.MJU_BACKUP_SELFTEST === "1") throw new Error("the self-test must use a local database");
    if (user !== `backup_reader.${PRODUCTION_REF}`) throw new Error("BACKUP_DATABASE_URL must use the read-only backup_reader role of Production");
    if (!url.hostname.endsWith(".pooler.supabase.com")) throw new Error("unexpected database host");
    if ((url.port || "5432") !== "5432") throw new Error("use the session pooler (port 5432): a snapshot needs one session");
  }
  const password = decodeURIComponent(url.password);
  // Only host, port, user and database are kept: an sslmode-style parameter in the secret cannot weaken TLS.
  const database = decodeURIComponent(url.pathname.slice(1)) || "postgres";
  return { local, host: url.hostname, port: Number(url.port || 5432), user, password, database };
}

/** Reads one Storage object. Self-test: a local folder; otherwise the Supabase S3 endpoint. */
async function storageReader(env) {
  if (env.MJU_BACKUP_SELFTEST === "1") {
    const root = path.resolve(env.MJU_SELFTEST_STORAGE ?? "");
    return async (bucket, key) => fs.readFileSync(path.join(root, bucket, key));
  }
  const accessKeyId = env.SUPABASE_S3_ACCESS_KEY_ID, secretAccessKey = env.SUPABASE_S3_SECRET_ACCESS_KEY;
  if (!accessKeyId || !secretAccessKey) throw new Error("the Storage S3 key is missing");
  const { S3Client, GetObjectCommand } = await import("@aws-sdk/client-s3");
  const s3 = new S3Client({
    endpoint: `https://${PRODUCTION_REF}.storage.supabase.co/storage/v1/s3`,
    region: env.SUPABASE_S3_REGION || "ap-northeast-2",
    forcePathStyle: true,
    credentials: { accessKeyId, secretAccessKey },
  });
  return async (bucket, key) => Buffer.from(await (await s3.send(new GetObjectCommand({ Bucket: bucket, Key: key }))).Body.transformToByteArray());
}

/** Pure. A path for an object inside the output folder, or an error (no traversal out of it). */
export function objectFile(storageRoot, bucket, name) {
  const root = path.resolve(storageRoot);
  const file = path.resolve(root, bucket, name);
  if (!file.startsWith(path.join(root, bucket) + path.sep)) throw new Error("unsafe Storage path");
  return file;
}

/** Writes the backup folder (layout of scripts/backup/backup.mjs, without db/full.dump). */
export async function dumpBackup(outDir, env = process.env) {
  const src = sourceFromEnv(env);
  if (fs.existsSync(outDir) && fs.readdirSync(outDir).length) throw new Error("the output folder is not empty");
  const read = await storageReader(env);
  const { default: pg } = await import("pg");
  fs.mkdirSync(path.join(outDir, "db"), { recursive: true });
  fs.mkdirSync(path.join(outDir, "storage"), { recursive: true });

  const childEnv = {
    PATH: env.PATH, PGPASSWORD: src.password, PGCONNECT_TIMEOUT: "20",
    ...(src.local ? { PGSSLMODE: "disable" } : { PGSSLMODE: "verify-full", PGSSLROOTCERT: CA_FILE }),
  };
  const run = (name, args, signal) => new Promise((resolve, reject) => {
    execFile(path.join(env.PG_BIN ?? "", name), args, { env: childEnv, maxBuffer: 1 << 30, signal, timeout: 15 * 60_000 }, (error, stdout) => {
      if (error) reject(new Error(`${name} failed (${error.code ?? error.name}); diagnostics suppressed`));
      else resolve(stdout);
    });
  });
  const conn = ["-h", src.host, "-p", String(src.port), "-U", src.user, "-d", src.database];
  const client = () => new pg.Client({
    host: src.host, port: src.port, user: src.user, password: src.password, database: src.database, connectionTimeoutMillis: 20_000,
    ssl: src.local ? false : { ca: fs.readFileSync(CA_FILE, "utf8"), rejectUnauthorized: true },
  });

  const db = client();
  await db.connect();
  /** @type {Record<string, number>} */
  const counts = {};
  let migrations = [], buckets = [], objects = [], realtime = null, serverVersion = "";
  try {
    serverVersion = (await db.query("SHOW server_version")).rows[0].server_version;
    await withBackupSnapshot(db, async (snapshot, signal) => {
      for (const { tablename } of (await db.query("SELECT tablename FROM pg_tables WHERE schemaname = 'public' ORDER BY 1")).rows) {
        counts[tablename] = Number((await db.query(`SELECT count(*) FROM public."${tablename.replaceAll('"', '""')}"`)).rows[0].count);
      }
      migrations = (await db.query("SELECT migration_name FROM _prisma_migrations WHERE finished_at IS NOT NULL ORDER BY 1")).rows.map((r) => r.migration_name);
      buckets = (await db.query("SELECT id, public FROM storage.buckets ORDER BY id")).rows;
      objects = (await db.query("SELECT id, bucket_id, name, metadata, updated_at, version FROM storage.objects ORDER BY bucket_id, name")).rows;
      realtime = await captureRealtimeAuthorization(db);
      if (realtime) assertRealtimeAuthorization(realtime);
      await run("pg_dump", [...conn, "--snapshot", snapshot, "-Fc", "-n", "public", "-f", path.join(outDir, "db/public.dump")], signal);
      await run("pg_dump", [...conn, "--snapshot", snapshot, "-s", "-n", "public", "-f", path.join(outDir, "db/public-schema.sql")], signal);
    });
  } finally { await db.end(); }
  if (!Object.keys(counts).length || !migrations.length) throw new Error("the source has no tables or no migration history");
  fs.writeFileSync(path.join(outDir, "db/public.toc.txt"), await run("pg_restore", ["--list", path.join(outDir, "db/public.dump")]));
  fs.writeFileSync(path.join(outDir, "db/rowcounts.json"), JSON.stringify({ takenAt: new Date().toISOString(), serverVersion, counts, migrations }, null, 1));
  if (realtime) {
    fs.writeFileSync(path.join(outDir, "db/realtime-authorization.json"), JSON.stringify(realtime, null, 2));
    fs.writeFileSync(path.join(outDir, "db/realtime-rebuild.sql"), realtimeRebuildSql(ROOT));
  }

  // Inventory from the SAME snapshot, so a photo uploaded meanwhile is simply not part of this backup.
  const manifest = { buckets: buckets.map((b) => ({ id: b.id, public: b.public })), objects: /** @type {Record<string, any[]>} */ ({}) };
  let bytes = 0, files = 0;
  for (const b of buckets) {
    manifest.objects[b.id] = [];
    for (const o of objects.filter((x) => x.bucket_id === b.id)) {
      const entry = { path: o.name, size: o.metadata?.size, etag: o.metadata?.eTag, mimetype: o.metadata?.mimetype, version: o.version, updatedAt: o.updated_at, id: o.id };
      let buf;
      try { buf = await read(b.id, o.name); } catch { throw new Error("a Storage object of the snapshot is unavailable; backup incomplete"); }
      assertSnapshotBytes(entry, buf);
      const file = objectFile(path.join(outDir, "storage"), b.id, o.name);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, buf);
      manifest.objects[b.id].push({ ...entry, sha256: createHash("sha256").update(buf).digest("hex"), downloadedBytes: buf.length });
      bytes += buf.length; files++;
    }
  }
  const after = client();
  await after.connect();
  try { assertSnapshotObjects(objects, (await after.query("SELECT id, bucket_id, name, updated_at, version FROM storage.objects")).rows); }
  finally { await after.end(); }
  fs.writeFileSync(path.join(outDir, "storage/objects.json"), JSON.stringify(manifest, null, 1));

  const all = [];
  const walk = (d) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else all.push(p); } };
  walk(outDir);
  fs.writeFileSync(path.join(outDir, "SHA256SUMS"), all.sort().map((f) => `${createHash("sha256").update(fs.readFileSync(f)).digest("hex")}  ${path.relative(outDir, f).split(path.sep).join("/")}`).join("\n") + "\n");
  // kept with the encrypted copy in the private store, never printed
  return { serverVersion, tables: Object.keys(counts).length, rows: Object.values(counts).reduce((a, b) => a + b, 0), lastMigration: migrations.at(-1), migrations: migrations.length, storageObjects: files, storageBytes: bytes };
}
