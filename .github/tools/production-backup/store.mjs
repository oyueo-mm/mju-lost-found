// Where the encrypted cloud backups are kept: GitHub Releases of a PRIVATE repository (free, no payment method), one
// release per backup with backup.tar.age and manifest.json. A `file:` store (a local folder) is for the self-test.
//
// The token is a fine-grained personal access token for that one repository (Contents: read and write). It can read only
// ciphertext; it can also delete, so the store is not a protection against someone who takes over the GitHub account
// (PRODUCTION-OPS.md 7장: a second, locked copy is the owner's later choice).
import fs from "node:fs";
import path from "node:path";

import { selectKeep } from "../../../scripts/backup/retention.mjs";
import { sha256 } from "./seal.mjs";

export const FILES = ["backup.tar.age", "manifest.json"];
const TAG = /^backup-(\d{4}-\d{2}-\d{2})-(daily|release)-(\d{1,20})$/;
/** Newest 7 days and the newest backup of each of the newest 4 weeks: about 5 weeks at most. */
export const CLOUD_POLICY = { daily: 7, weekly: 4, monthly: 0 };
/** Deleted accounts must leave the backups too: nothing older than this is kept, even when backups were sparse. */
export const MAX_AGE_DAYS = 35;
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
    async put(tag, files) { fs.mkdirSync(at(tag), { recursive: true }); for (const [n, b] of Object.entries(files)) fs.writeFileSync(path.join(at(tag), n), b); },
    async get(tag, name) { return fs.readFileSync(path.join(at(tag), name)); },
    async list() { return fs.existsSync(root) ? fs.readdirSync(root).filter((t) => TAG.test(t)) : []; },
    async remove(tag) { fs.rmSync(at(tag), { recursive: true, force: true }); },
  };
}

/** @param {{ repo: string, token: string, fetchFn?: typeof fetch }} opts */
export function releaseStore({ repo, token, fetchFn = fetch }) {
  if (!/^[A-Za-z0-9-]+\/[A-Za-z0-9._-]+$/.test(repo ?? "")) throw new Error("BACKUP_STORE_REPO must be owner/name");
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

/** @param {Record<string, string | undefined>} env */
export function openStore(env) {
  const file = env.BACKUP_STORE_DIR;
  if (file) {
    if (env.MJU_BACKUP_SELFTEST !== "1") throw new Error("a folder store is accepted only in the self-test");
    return fileStore(path.resolve(file));
  }
  return releaseStore({ repo: env.BACKUP_STORE_REPO ?? "", token: env.BACKUP_STORE_TOKEN ?? "" });
}

/** Stores a sealed backup (read back and compared), then prunes by the retention rule. */
export async function publishBackup(store, tag, files, today) {
  await store.dropDrafts?.();
  await store.put(tag, files);
  for (const [name, bytes] of Object.entries(files)) if (sha256(await store.get(tag, name)) !== sha256(bytes)) throw new Error("the stored backup does not read back identically");
  const prune = planCloudRetention(await store.list(), today).filter((t) => t !== tag);
  for (const t of prune) await store.remove(t);
  return { pruned: prune.length, kept: (await store.list()).length };
}
