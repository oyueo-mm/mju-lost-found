// Cloud backup tool (.github/tools/production-backup, docs/operations/PRODUCTION-OPS.md 3장): the decisions that need no
// database. The real dump -> restore -> encrypt -> store -> decrypt run is production-backup-selftest.yml.
import { describe, expect, it } from "vitest";
import { objectFile, sourceFromEnv } from "../../.github/tools/production-backup/source.mjs";
import { recipientsFrom, sha256 } from "../../.github/tools/production-backup/seal.mjs";
import { bucketStore, FILES, kstDay, openStore, planCloudRetention, publishBackup, releaseStore, tagFor } from "../../.github/tools/production-backup/store.mjs";

const url = (user: string, host = "aws-0-ap-northeast-2.pooler.supabase.com", port = 5432) => `postgresql://${user}:x@${host}:${port}/postgres?sslmode=disable`;

describe("source", () => {
  it("accepts only the read-only role of Production over the session pooler", () => {
    expect(sourceFromEnv({ BACKUP_DATABASE_URL: url("backup_reader.tmifqtyxojtuoejxjrng") })).toMatchObject({ local: false, port: 5432 });
    for (const bad of [url("postgres.tmifqtyxojtuoejxjrng"), url("backup_reader.swqvlihgupranzfzjevb"), url("backup_reader.tmifqtyxojtuoejxjrng", "evil.example.com"), url("backup_reader.tmifqtyxojtuoejxjrng", undefined, 6543), "", "https://x"]) {
      expect(() => sourceFromEnv({ BACKUP_DATABASE_URL: bad })).toThrow();
    }
  });
  it("a local database only in the self-test, and the self-test never a remote one", () => {
    const local = "postgresql://backup_reader@127.0.0.1:55440/source";
    expect(() => sourceFromEnv({ BACKUP_DATABASE_URL: local })).toThrow();
    expect(sourceFromEnv({ BACKUP_DATABASE_URL: local, MJU_BACKUP_SELFTEST: "1" }).local).toBe(true);
    expect(() => sourceFromEnv({ BACKUP_DATABASE_URL: url("backup_reader.tmifqtyxojtuoejxjrng"), MJU_BACKUP_SELFTEST: "1" })).toThrow();
  });
  it("Storage names cannot leave the backup folder", () => {
    expect(objectFile("/tmp/s", "post-images", "found/1/a.png")).toMatch(/post-images.found.1.a\.png$/);
    for (const name of ["../x", "a/../../chat-images/x", "/etc/passwd/../../../x/.."]) {
      if (name.startsWith("/")) continue;
      expect(() => objectFile("/tmp/s", "post-images", name)).toThrow();
    }
  });
});

describe("encryption settings", () => {
  const pub = `age1${"q".repeat(58)}`;
  it("takes public keys only and names a pasted private key without repeating it", () => {
    expect(recipientsFrom(`${pub}, ${pub}`)).toEqual([pub]);
    expect(() => recipientsFrom("")).toThrow();
    expect(() => recipientsFrom("age1short")).toThrow();
    let message = "";
    try { recipientsFrom("AGE-SECRET-KEY-1ABCDEF"); } catch (e) { message = (e as Error).message; }
    expect(message).toMatch(/PRIVATE key/);
    expect(message).not.toMatch(/ABCDEF/);
  });
});

describe("retention: 7 daily, 4 weekly, 3 monthly, release backups two weeks", () => {
  const day = (n: number) => new Date(Date.UTC(2027, 0, 31) - n * 86400_000).toISOString().slice(0, 10);
  const daily = (n: number, run = 1) => `backup-${day(n)}-daily-${run}`;
  it("keeps the same backups as the laptop rule, about three months at most", () => {
    const tags = Array.from({ length: 200 }, (_, i) => daily(i));
    const pruned = planCloudRetention(tags, day(0));
    const kept = tags.filter((t) => !pruned.includes(t));
    for (let i = 0; i < 7; i++) expect(kept).toContain(daily(i));
    expect(kept.length).toBeLessThanOrEqual(14);
    expect(kept).toEqual(expect.arrayContaining(["backup-2026-12-31-daily-1", "backup-2026-11-30-daily-1"]));
    expect(Math.max(...kept.map((t) => tags.indexOf(t)))).toBeLessThanOrEqual(93);
    // sparse: an old backup does not stay only because nothing newer replaced it
    expect(planCloudRetention([daily(0), daily(1), daily(2), daily(94), daily(150)], day(0))).toEqual([daily(150), daily(94)]);
  });
  it("one backup per day counts, the newest run; a recent release backup is never pruned; foreign names never listed", () => {
    const tags = [daily(0, 2), daily(0, 10), ...Array.from({ length: 12 }, (_, i) => daily(i + 1)), `backup-${day(12)}-release-5`, daily(40), `backup-${day(41)}-release-5`, "v1.0", "backup-x"];
    const pruned = planCloudRetention(tags, day(0));
    expect(pruned).toContain(daily(0, 2));
    expect(pruned).not.toContain(daily(0, 10));
    expect(pruned).not.toContain(`backup-${day(12)}-release-5`);
    expect(pruned).not.toContain(daily(40)); // the newest of its month
    expect(pruned).toContain(`backup-${day(41)}-release-5`);
    expect(pruned).not.toContain("v1.0");
    expect(pruned).not.toContain("backup-x");
  });
  it("deletes nothing when fewer than three backups would remain", () => {
    expect(planCloudRetention([daily(0, 1), daily(0, 2), daily(0, 3)], day(0))).toEqual([]);
  });
  it("names use the Korean day", () => {
    expect(kstDay(new Date("2027-01-01T16:00:00Z"))).toBe("2027-01-02");
    expect(tagFor(new Date("2027-01-01T16:00:00Z"), "daily", "77")).toBe("backup-2027-01-02-daily-77");
    expect(() => tagFor(new Date(), "daily", "x/y")).toThrow();
  });
});

/** A small in-memory GitHub: enough of the releases API for one repository. */
function fakeGitHub({ isPrivate = true, corrupt = false } = {}) {
  const releases: { id: number; tag_name: string; draft: boolean; assets: { id: number; name: string; bytes: Buffer }[] }[] = [];
  const calls: string[] = [];
  let next = 1;
  const json = (v: unknown, status = 200) => new Response(JSON.stringify(v), { status });
  const fetchFn = async (input: string, init: { method?: string; body?: unknown } = {}) => {
    const u = new URL(input), m = init.method ?? "GET";
    calls.push(`${m} ${u.pathname}`);
    if (u.pathname === "/repos/o/store") return json({ private: isPrivate });
    if (u.host === "uploads.github.com") {
      const r = releases.find((x) => x.id === Number(u.pathname.split("/")[5]))!;
      const bytes = Buffer.from(init.body as Uint8Array);
      r.assets.push({ id: next++, name: u.searchParams.get("name")!, bytes: corrupt ? Buffer.concat([bytes, Buffer.from("x")]) : bytes });
      return json({}, 201);
    }
    const id = Number(u.pathname.split("/").at(-1));
    if (u.pathname.includes("/releases/assets/")) return new Response(new Uint8Array(releases.flatMap((r) => r.assets).find((a) => a.id === id)!.bytes));
    if (u.pathname.endsWith("/releases") && m === "POST") { const r = { id: next++, assets: [], ...JSON.parse(init.body as string) }; releases.push(r); return json(r, 201); }
    if (u.pathname.endsWith("/releases")) return json(releases);
    if (u.pathname.includes("/git/refs/tags/")) return new Response(null, { status: 204 });
    const r = releases.find((x) => x.id === id)!;
    if (m === "PATCH") { Object.assign(r, JSON.parse(init.body as string)); return json(r); }
    if (m === "DELETE") { releases.splice(releases.indexOf(r), 1); return new Response(null, { status: 204 }); }
    return json(r);
  };
  return { fetchFn: fetchFn as unknown as typeof fetch, releases, calls };
}

describe("release store", () => {
  const files = { [FILES[0]]: Buffer.from("cipher"), [FILES[1]]: Buffer.from("{}") };
  it("publishes only after both files read back, then lists it", async () => {
    const gh = fakeGitHub();
    const store = releaseStore({ repo: "o/store", token: "t", fetchFn: gh.fetchFn });
    const r = await publishBackup(store, "backup-2027-01-02-daily-1", files, "2027-01-02");
    expect(r).toEqual({ pruned: 0, refused: 0, overdue: 0, kept: 1 });
    expect(sha256(await store.get("backup-2027-01-02-daily-1", FILES[0]))).toBe(sha256(files[FILES[0]]));
    await expect(store.put("backup-2027-01-02-daily-1", files)).rejects.toThrow(/already exists/);
  });
  it("a draft left by a failed upload is deleted by the next backup", async () => {
    const gh = fakeGitHub();
    gh.releases.push({ id: 900, tag_name: "backup-2027-01-01-daily-1", draft: true, assets: [] }, { id: 901, tag_name: "v1.0", draft: true, assets: [] });
    await publishBackup(releaseStore({ repo: "o/store", token: "t", fetchFn: gh.fetchFn }), "backup-2027-01-02-daily-2", files, "2027-01-02");
    expect(gh.releases.map((r) => r.tag_name)).toEqual(["v1.0", "backup-2027-01-02-daily-2"]);
  });
  it("a damaged upload is removed and never published", async () => {
    const gh = fakeGitHub({ corrupt: true });
    const store = releaseStore({ repo: "o/store", token: "t", fetchFn: gh.fetchFn });
    await expect(publishBackup(store, "backup-2027-01-02-daily-1", files, "2027-01-02")).rejects.toThrow(/read back/);
    expect(gh.releases).toEqual([]);
  });
  it("refuses a public repository before sending anything", async () => {
    const gh = fakeGitHub({ isPrivate: false });
    await expect(publishBackup(releaseStore({ repo: "o/store", token: "t", fetchFn: gh.fetchFn }), "backup-2027-01-02-daily-1", files, "2027-01-02")).rejects.toThrow(/not private/);
    expect(gh.calls.filter((c) => !c.startsWith("GET"))).toEqual([]);
  });
  it("a bucket: listed only when complete, leftovers and pruned backups are deleted, other objects never touched", async () => {
    const objects = new Map<string, Buffer>([["backup-2027-01-01-daily-1/backup.tar.age", Buffer.from("half")], ["backup-notes.txt", Buffer.from("x")], ["backup-2026-09-01-daily-1/backup.tar.age", Buffer.from("o")], ["backup-2026-09-01-daily-1/manifest.json", Buffer.from("o")], ["backup-2026-09-01-daily-1/complete", Buffer.from("o")]]);
    let corrupt = false;
    const s3 = { put: async (k: string, b: Buffer) => void objects.set(k, corrupt ? Buffer.from("bad") : b), get: async (k: string) => objects.get(k)!, keys: async () => [...objects.keys()], del: async (k: string) => void objects.delete(k) };
    const store = bucketStore({ s3 });
    expect(await store.list()).toEqual(["backup-2026-09-01-daily-1"]);
    for (const n of [2, 3, 4]) await publishBackup(store, `backup-2027-01-0${n}-daily-1`, files, `2027-01-0${n}`);
    expect((await store.list()).sort()).toEqual(["backup-2027-01-02-daily-1", "backup-2027-01-03-daily-1", "backup-2027-01-04-daily-1"]);
    expect(objects.has("backup-2027-01-01-daily-1/backup.tar.age")).toBe(false);
    expect(objects.has("backup-notes.txt")).toBe(true);
    await expect(store.put("backup-2027-01-04-daily-1", files)).rejects.toThrow(/already exists/);
    corrupt = true;
    await expect(publishBackup(store, "backup-2027-01-05-daily-1", files, "2027-01-05")).rejects.toThrow(/read back/);
    expect(await store.list()).toHaveLength(3);
    expect([...objects.keys()].some((k) => k.startsWith("backup-2027-01-05"))).toBe(false);
  });
  /** A bucket whose lock rule refuses to delete anything stored on `locked` days. */
  const lockedBucket = (locked: (key: string) => boolean) => {
    const objects = new Map<string, Buffer>();
    const state = { corrupt: false };
    const s3 = {
      put: async (k: string, b: Buffer) => void objects.set(k, state.corrupt ? Buffer.from("bad") : b),
      get: async (k: string) => objects.get(k)!, keys: async () => [...objects.keys()],
      del: async (k: string) => { if (locked(k)) throw Object.assign(new Error("locked"), { name: "AccessDenied" }); objects.delete(k); },
    };
    return { objects, state, store: bucketStore({ s3 }) };
  };
  it("a locked bucket: a release backup after today's daily one succeeds, and the daily one goes once unlocked", async () => {
    let lock = true;
    const { store } = lockedBucket(() => lock);
    for (const n of [1, 2, 3]) await publishBackup(store, `backup-2027-01-0${n}-daily-1`, files, `2027-01-0${n}`);
    expect(await publishBackup(store, "backup-2027-01-03-release-2", files, "2027-01-03")).toEqual({ pruned: 0, refused: 1, overdue: 0, kept: 4 });
    expect(await store.list()).toContain("backup-2027-01-03-release-2");
    lock = false;
    expect(await publishBackup(store, "backup-2027-01-04-daily-1", files, "2027-01-04")).toMatchObject({ pruned: 1, refused: 0 });
    expect(await store.list()).not.toContain("backup-2027-01-03-daily-1");
  });
  it("a locked bucket: an upload that did not read back is never listed, though its files stay for now", async () => {
    let lock = true;
    const { objects, state, store } = lockedBucket(() => lock);
    state.corrupt = true;
    await expect(publishBackup(store, "backup-2027-01-01-daily-1", files, "2027-01-01")).rejects.toThrow(/read back/);
    expect(objects.size).toBeGreaterThan(0);
    // both files present but never confirmed
    for (const f of FILES) objects.set(`backup-2027-01-01-daily-1/${f}`, Buffer.from("bad"));
    expect(await store.list()).toEqual([]);
    state.corrupt = lock = false;
    await publishBackup(store, "backup-2027-01-02-daily-1", files, "2027-01-02");
    expect([...objects.keys()].every((k) => k.startsWith("backup-2027-01-02-daily-1/"))).toBe(true);
  });
  it("a refused deletion past the promised age is reported", async () => {
    const { store } = lockedBucket((k) => k.startsWith("backup-2026-09-01"));
    await publishBackup(store, "backup-2026-09-01-daily-1", files, "2026-09-01");
    for (const n of [1, 2]) await publishBackup(store, `backup-2027-01-0${n}-daily-1`, files, `2027-01-0${n}`);
    expect(await publishBackup(store, "backup-2027-01-03-daily-1", files, "2027-01-03")).toMatchObject({ refused: 1, overdue: 1 });
  });
  it("a folder store exists only in the self-test", () => {
    expect(() => openStore({ BACKUP_STORE_DIR: "/tmp/x" })).toThrow();
    expect(() => openStore({ BACKUP_STORE: "github:o/store" })).toThrow(/token/);
    const bucket = `r2:${"0a".repeat(16)}.us/mju-find-backup`;
    expect(() => openStore({ BACKUP_STORE: bucket, BACKUP_STORE_TOKEN: "only-one-part" })).toThrow(/access key id/);
    expect(openStore({ BACKUP_STORE: bucket, BACKUP_STORE_TOKEN: "id:part" })).toHaveProperty("dropDrafts");
    // a bucket outside the US jurisdiction is refused: the privacy policy names the country
    for (const bad of ["", "o/store", "r2:x/y", "https://example.com", `r2:${"0a".repeat(16)}/mju-find-backup`, `r2:${"0a".repeat(16)}.us/a/b`]) expect(() => openStore({ BACKUP_STORE: bad, BACKUP_STORE_TOKEN: "id:part" })).toThrow(/BACKUP_STORE must/);
  });
});
