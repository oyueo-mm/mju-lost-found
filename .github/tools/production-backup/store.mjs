// Where the encrypted cloud backups are kept (the owner's choice, PRODUCTION-OPS.md 3장): BACKUP_STORE is
//   r2:<account id>.us/<bucket>  Cloudflare R2 bucket in the US jurisdiction, one folder per backup;
//                              BACKUP_STORE_TOKEN = <access key id>:<secret> of a token for that one bucket
//                              (Object Read & Write)
//   github:<owner>/<name>      Releases of a PRIVATE repository, one release per backup; BACKUP_STORE_TOKEN = a
//                              fine-grained token for that one repository (Contents: read and write)
// each holding backup.tar.age and manifest.json. A folder store (BACKUP_STORE_DIR) is for the self-test only.
//
// The credential can read only ciphertext; it can also delete, unless the bucket has a lock rule (R2 only).
import fs from "node:fs";
import path from "node:path";

import { POLICY, selectKeep } from "../../../scripts/backup/retention.mjs";
import { sha256 } from "./seal.mjs";

export const FILES = ["backup.tar.age", "manifest.json"];
const TAG = /^backup-(\d{4}-\d{2}-\d{2})-(daily|release)-(\d{1,20})$/;
/** Same rule as the laptop's automatic backups (7 daily, 4 weekly, 3 monthly): one promise in the privacy policy. */
export const CLOUD_POLICY = POLICY;
/** Deleted accounts must leave the backups too: nothing older than this ("about 3 months") is kept, even when sparse. */
export const MAX_AGE_DAYS = 93;
/** A backup taken for a release stays at least this long, whatever the daily rule says. */
export const RELEASE_KEEP_DAYS = 14;

export const kstDay = (/** @type {Date} */ at) => new Date(at.getTime() + 9 * 3600_000).toISOString().slice(0, 10);
export function tagFor(at, kind, runId) {
  const tag = `backup-${kstDay(at)}-${kind}-${runId}`;
  if (!TAG.test(tag)) throw new Error("bad backup name");
  return tag;
}

/**
 * Pure. Which stored backups may be deleted after a new one was stored and read back. Only names this tool made are ever
 * listed; per day the newest run counts; nothing is deleted when fewer than 3 backups would remain.
 * @param {string[]} tags @param {string} today YYYY-MM-DD (KST) @returns {string[]}
 */
export function planCloudRetention(tags, today) {
  const items = tags.map((t) => TAG.exec(t)).filter((m) => m !== null).map((m) => ({ tag: m[0], day: m[1], kind: m[2], run: BigInt(m[3]) })).filter((x) => x.day <= today);
  const before = (/** @type {number} */ n) => new Date(Date.parse(`${today}T00:00:00Z`) - n * 86400_000).toISOString().slice(0, 10);
  const oldest = before(MAX_AGE_DAYS), releaseSince = before(RELEASE_KEEP_DAYS);
  const days = selectKeep(items.map((x) => x.day).filter((d) => d >= oldest), CLOUD_POLICY);
  /** @type {Map<string, typeof items[number]>} */
  const newest = new Map();
  for (const x of items) if (days.has(x.day) && (!newest.has(x.day) || x.run > newest.get(x.day).run)) newest.set(x.day, x);
  const keep = new Set([...newest.values()].map((x) => x.tag));
  for (const x of items) if (x.kind === "release" && x.day >= releaseSince) keep.add(x.tag);
  if (keep.size < 3) return [];
  return items.filter((x) => !keep.has(x.tag)).map((x) => x.tag).sort();
}

function fileStore(root) {
  const at = (tag) => { if (!TAG.test(tag)) throw new Error("bad backup name"); return path.join(root, tag); };
  return {
    async put(tag, files) { fs.mkdirSync(at(tag), { recursive: true }); for (const [n, b] of Object.entries(files)) { const f = path.join(at(tag), n); fs.writeFileSync(f, b); if (sha256(fs.readFileSync(f)) !== sha256(b)) throw new Error("the stored backup does not read back identically"); } },
    async get(tag, name) { return fs.readFileSync(path.join(at(tag), name)); },
    async list() { return fs.existsSync(root) ? fs.readdirSync(root).filter((t) => TAG.test(t)) : []; },
    async remove(tag) { fs.rmSync(at(tag), { recursive: true, force: true }); },
  };
}

/** @param {{ repo: string, token: string, fetchFn?: typeof fetch }} opts */
export function releaseStore({ repo, token, fetchFn = fetch }) {
  if (!/^[A-Za-z0-9-]+\/[A-Za-z0-9._-]+$/.test(repo ?? "")) throw new Error("BACKUP_STORE must be github:owner/name");
  if (!token) throw new Error("the backup store token is missing");
  const call = async (method, url, { body, type = "application/json", accept = "application/vnd.github+json", ok = [200, 201, 204] } = {}) => {
    const res = await fetchFn(url, { method, body, headers: { Authorization: `Bearer ${token}`, Accept: accept, "X-GitHub-Api-Version": "2022-11-28", "User-Agent": "mju-find-production-backup", ...(body === undefined ? {} : { "Content-Type": type }) }, signal: AbortSignal.timeout(300_000) });
    // the path only: no response text (public log)
    if (!ok.includes(res.status)) throw new Error(`backup store: ${method} ${new URL(url).pathname.split("/").slice(4, 6).join("/")} answered ${res.status}`);
    return res;
  };
  const api = `https://api.github.com/repos/${repo}`;
  /** Never store or read a backup in a repository that is not private. */
  let checked = false;
  const assertPrivate = async () => {
    if (checked) return;
    if ((await (await call("GET", api)).json()).private !== true) throw new Error("the backup store repository is not private; refusing");
    checked = true;
  };
  const releases = async () => {
    await assertPrivate();
    const out = [];
    for (let page = 1; page <= 10; page++) {
      const rows = await (await call("GET", `${api}/releases?per_page=100&page=${page}`)).json();
      out.push(...rows);
      if (rows.length < 100) break;
    }
    return out.filter((r) => TAG.test(r.tag_name));
  };
  const asset = async (release, name) => {
    const a = (release.assets ?? []).find((x) => x.name === name);
    if (!a) throw new Error("the stored backup is incomplete");
    return Buffer.from(await (await call("GET", `${api}/releases/assets/${Number(a.id)}`, { accept: "application/octet-stream" })).arrayBuffer());
  };
  const drop = async (release) => {
    await call("DELETE", `${api}/releases/${Number(release.id)}`);
    if (!release.draft) await call("DELETE", `${api}/git/refs/tags/${release.tag_name}`, { ok: [204, 404, 422] });
  };
  return {
    // Uploaded into a draft, read back, and only then published: a listed (published) backup is always complete.
    async put(tag, files) {
      if ((await releases()).some((r) => r.tag_name === tag && !r.draft)) throw new Error("this backup name already exists");
      const release = await (await call("POST", `${api}/releases`, { body: JSON.stringify({ tag_name: tag, name: tag, draft: true, make_latest: "false" }) })).json();
      try {
        for (const [name, bytes] of Object.entries(files)) {
          await call("POST", `https://uploads.github.com/repos/${repo}/releases/${Number(release.id)}/assets?name=${encodeURIComponent(name)}`, { body: bytes, type: "application/octet-stream" });
        }
        const now = await (await call("GET", `${api}/releases/${Number(release.id)}`)).json();
        for (const [name, bytes] of Object.entries(files)) if (sha256(await asset(now, name)) !== sha256(bytes)) throw new Error("the uploaded backup does not read back identically");
        await call("PATCH", `${api}/releases/${Number(release.id)}`, { body: JSON.stringify({ draft: false, make_latest: "false" }) });
      } catch (error) {
        await drop({ ...release, draft: true }).catch(() => {});
        throw error;
      }
    },
    async get(tag, name) {
      const r = (await releases()).find((x) => x.tag_name === tag && !x.draft);
      if (!r) throw new Error("no such backup");
      return asset(r, name);
    },
    async list() { return (await releases()).filter((r) => !r.draft).map((r) => r.tag_name); },
    /** Drafts are uploads that failed (runs never overlap: one concurrency group). They are not listed, so they go here. */
    async dropDrafts() { for (const r of (await releases()).filter((x) => x.draft)) await drop(r); },
    async remove(tag) { const r = (await releases()).find((x) => x.tag_name === tag); if (r) await drop(r); },
  };
}

/**
 * An S3-compatible bucket (Cloudflare R2). The marker is written last, after both files read back identically: a backup
 * without it is an upload that failed, is never listed, and is removed by a later run. (With a lock rule on the bucket
 * the files of a failed upload cannot be deleted at once, so their presence alone proves nothing.)
 * @param {{ s3: { put(key: string, body: Buffer): Promise<void>, get(key: string): Promise<Buffer>, keys(): Promise<string[]>, del(key: string): Promise<void> } }} opts
 */
export function bucketStore({ s3 }) {
  const MARKER = "complete", NAMES = [...FILES, MARKER];
  const split = async () => {
    const byTag = new Map();
    for (const key of await s3.keys()) {
      const [tag, name, more] = key.split("/");
      if (more !== undefined || !TAG.test(tag) || !NAMES.includes(name)) continue; // not ours: never listed, never deleted
      byTag.set(tag, [...(byTag.get(tag) ?? []), name]);
    }
    return byTag;
  };
  const at = (tag, name) => { if (!TAG.test(tag) || !NAMES.includes(name)) throw new Error("bad backup name"); return `${tag}/${name}`; };
  const drop = async (tag, names) => { for (const n of [MARKER, ...FILES]) if (names.includes(n)) await s3.del(at(tag, n)); };
  return {
    async put(tag, files) {
      if ((await split()).has(tag)) throw new Error("this backup name already exists");
      try {
        for (const name of FILES) {
          await s3.put(at(tag, name), files[name]);
          if (sha256(await s3.get(at(tag, name))) !== sha256(files[name])) throw new Error("the uploaded backup does not read back identically");
        }
        await s3.put(at(tag, MARKER), Buffer.from("read back identically\n"));
      } catch (error) {
        await drop(tag, NAMES).catch(() => {});
        throw error;
      }
    },
    get: (tag, name) => s3.get(at(tag, name)),
    async list() { return [...await split()].filter(([, names]) => names.length === NAMES.length).map(([tag]) => tag); },
    // a lock rule of the bucket may refuse this for some days; the next run tries again
    async dropDrafts() { for (const [tag, names] of await split()) if (names.length < NAMES.length) await drop(tag, names).catch(() => {}); },
    async remove(tag) { await drop(tag, (await split()).get(tag) ?? []); },
  };
}

/** The four calls bucketStore needs, on one R2 bucket. The SDK is loaded on first use. */
export function r2Client({ account, bucket, accessKeyId, secretAccessKey }) {
  let loaded;
  const sdk = () => (loaded ??= import("@aws-sdk/client-s3").then((m) => ({
    m,
    // R2 does not take the SDK's default checksums (developers.cloudflare.com/r2/examples/aws/aws-sdk-js-v3)
    client: new m.S3Client({ endpoint: `https://${account}.r2.cloudflarestorage.com`, region: "auto", credentials: { accessKeyId, secretAccessKey }, requestChecksumCalculation: "WHEN_REQUIRED", responseChecksumValidation: "WHEN_REQUIRED" }),
  })));
  return {
    async put(key, body) { const { m, client } = await sdk(); await client.send(new m.PutObjectCommand({ Bucket: bucket, Key: key, Body: body, ContentType: "application/octet-stream" })); },
    async get(key) { const { m, client } = await sdk(); return Buffer.from(await (await client.send(new m.GetObjectCommand({ Bucket: bucket, Key: key }))).Body.transformToByteArray()); },
    async del(key) { const { m, client } = await sdk(); await client.send(new m.DeleteObjectCommand({ Bucket: bucket, Key: key })); },
    async keys() {
      const { m, client } = await sdk(), out = [];
      for (let next; ;) {
        const page = await client.send(new m.ListObjectsV2Command({ Bucket: bucket, Prefix: "backup-", ContinuationToken: next }));
        out.push(...(page.Contents ?? []).map((o) => o.Key));
        if (!page.IsTruncated) return out;
        next = page.NextContinuationToken;
      }
    },
  };
}

/** @param {Record<string, string | undefined>} env */
export function openStore(env) {
  const file = env.BACKUP_STORE_DIR;
  if (file) {
    if (env.MJU_BACKUP_SELFTEST !== "1") throw new Error("a folder store is accepted only in the self-test");
    return fileStore(path.resolve(file));
  }
  const where = env.BACKUP_STORE ?? "", token = env.BACKUP_STORE_TOKEN ?? "";
  if (where.startsWith("github:")) return releaseStore({ repo: where.slice("github:".length), token });
  // `.us` is required: the privacy policy names the United States, and only a bucket of that jurisdiction guarantees it
  const r2 = /^r2:([0-9a-f]{32}\.us)\/([a-z0-9][a-z0-9-]{1,61}[a-z0-9])$/.exec(where);
  if (!r2) throw new Error("BACKUP_STORE must be r2:<account id>.us/<bucket> (a bucket in the US jurisdiction) or github:<owner>/<name>");
  const key = /^([^\s:]+):([^\s:]+)$/.exec(token);
  if (!key) throw new Error("the backup store token must be <access key id>:<secret access key>");
  return bucketStore({ s3: r2Client({ account: r2[1], bucket: r2[2], accessKeyId: key[1], secretAccessKey: key[2] }) });
}

/**
 * Stores a sealed backup (every store reads it back and compares before it counts), then prunes by the retention rule.
 * Once the backup is stored, a refused deletion does not undo that: a bucket lock refuses it for the first days (e.g.
 * today's daily backup when a release backup follows), and the next run tries again. `overdue` = refused ones past the
 * longest age we promise: those need a person.
 */
export async function publishBackup(store, tag, files, today) {
  await store.dropDrafts?.();
  await store.put(tag, files);
  const prune = planCloudRetention(await store.list(), today).filter((t) => t !== tag);
  const refused = [];
  for (const t of prune) await store.remove(t).catch(() => refused.push(t));
  const oldest = new Date(Date.parse(`${today}T00:00:00Z`) - MAX_AGE_DAYS * 86400_000).toISOString().slice(0, 10);
  return { pruned: prune.length - refused.length, refused: refused.length, overdue: refused.filter((t) => TAG.exec(t)[1] < oldest).length, kept: (await store.list()).length };
}
