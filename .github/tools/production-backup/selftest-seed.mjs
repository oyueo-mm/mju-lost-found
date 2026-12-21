// Self-test only (selftest.sh): fills a LOCAL throwaway database with this repository's schema minus the newest
// migrations, made-up rows and two made-up images, the way the backup sees Production.
//
//   MJU_BACKUP_SELFTEST=1 node selftest-seed.mjs seed <admin url> <storage dir> <number of migrations left pending>
//   MJU_BACKUP_SELFTEST=1 node selftest-seed.mjs hold-lock <admin url> <seconds>   keeps "PostReturn" locked
import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";

import { SUPABASE_SHIM_SQL } from "../../../scripts/db/local-test-db.mjs";

const [mode, url, a, b] = process.argv.slice(2);
if (process.env.MJU_BACKUP_SELFTEST !== "1" || !/@127\.0\.0\.1:\d+\//.test(url ?? "")) throw new Error("self-test on 127.0.0.1 only");
const db = new pg.Client({ connectionString: url });
await db.connect();

if (mode === "hold-lock") {
  await db.query(`BEGIN; LOCK TABLE public."PostReturn" IN ACCESS EXCLUSIVE MODE`);
  console.log("locked");
  await new Promise((r) => setTimeout(r, Number(a) * 1000));
  await db.query("ROLLBACK");
  await db.end();
  process.exit(0);
}

const root = fileURLToPath(new URL("../../../prisma/migrations/", import.meta.url));
const all = fs.readdirSync(root, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name).sort();
const applied = all.slice(0, all.length - Number(b));

await db.query(SUPABASE_SHIM_SQL);
await db.query(`
  CREATE EXTENSION IF NOT EXISTS vector SCHEMA extensions;
  CREATE SCHEMA storage;
  CREATE TABLE storage.buckets (id text PRIMARY KEY, public boolean NOT NULL);
  CREATE TABLE storage.objects (id uuid PRIMARY KEY, bucket_id text NOT NULL, name text NOT NULL, metadata jsonb, updated_at timestamptz NOT NULL DEFAULT now(), version text);
  CREATE ROLE backup_reader LOGIN BYPASSRLS;
  GRANT pg_read_all_data TO backup_reader;
  CREATE TABLE public._prisma_migrations (id varchar(36) PRIMARY KEY, checksum varchar(64) NOT NULL, finished_at timestamptz, migration_name varchar(255) NOT NULL, logs text, rolled_back_at timestamptz, started_at timestamptz NOT NULL DEFAULT now(), applied_steps_count integer NOT NULL DEFAULT 0);
`);
for (const name of applied) {
  const sql = fs.readFileSync(path.join(root, name, "migration.sql"), "utf8");
  try { await db.query(sql); } catch (error) { throw new Error(`seed: migration ${name} failed (${error.code}): ${error.message}`); }
  await db.query(`INSERT INTO public._prisma_migrations (id, checksum, finished_at, migration_name, applied_steps_count) VALUES ($1, $2, now(), $3, 1)`, [randomUUID(), createHash("sha256").update(sql).digest("hex"), name]);
}

const user = (await db.query(`INSERT INTO public."User" (email, name, updated_at) VALUES ('selftest-marker@example.invalid', 'selftest-marker', now()) RETURNING id`)).rows[0].id;
for (let i = 0; i < 25; i++) await db.query(`INSERT INTO public."Announcement" (title, content, updated_at, created_by_user_id) VALUES ($1, $2, now(), $3)`, [`selftest-marker ${i}`, i === 0 ? "https://example.invalid/storage/v1/object/public/post-images/found/1/a.png" : "text", user]);

await db.query(`INSERT INTO storage.buckets VALUES ('post-images', true), ('chat-images', false), ('report-evidence', false)`);
for (const [bucket, name] of [["post-images", "found/1/a.png"], ["chat-images", "chat/1/b.png"]]) {
  const bytes = Buffer.from(`selftest-marker image ${name}`);
  const file = path.join(path.resolve(a), bucket, name);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, bytes);
  await db.query(`INSERT INTO storage.objects VALUES ($1, $2, $3, $4, now(), $5)`, [randomUUID(), bucket, name, { size: bytes.length, eTag: `"${createHash("md5").update(bytes).digest("hex")}"`, mimetype: "image/png" }, randomUUID()]);
}
await db.end();
console.log(all.slice(all.length - Number(b)).join(" "));
