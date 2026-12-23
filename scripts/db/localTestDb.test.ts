import { describe, expect, it } from "vitest";
import { assertLocalTestDatabase, childEnv, localMaxConnections, localPort, localUrl, parseArgs, stampLocalTestDatabase, DATA_DIR } from "./local-test-db.mjs";
import { databaseTarget } from "../../src/lib/db/accessPolicy.mjs";

describe("local-test-db boundaries", () => {
  it("hands out only a loopback URL that the access policy calls local", () => {
    const url = localUrl(54329);
    expect(new URL(url).hostname).toBe("127.0.0.1");
    expect(databaseTarget(url)).toBe("local");
  });

  it("replaces inherited database settings instead of using them", () => {
    const env = childEnv({
      DATABASE_URL: "postgresql://postgres.swqvlihgupranzfzjevb:x@aws-0.pooler.supabase.com:6543/postgres",
      DIRECT_URL: "postgresql://postgres:x@db.tmifqtyxojtuoejxjrng.supabase.co:5432/postgres",
      PREVIEW_DIRECT_URL: "p", PRODUCTION_DB_GATE_URL: "g", PGHOST: "db.example", PGPASSWORD: "pw",
      MJU_DB_OPERATION: "approved", MJU_DB_APPROVAL_REFERENCE: "ref", KEEP: "1",
    }, 54329);
    expect(env.DATABASE_URL).toBe(localUrl(54329));
    expect(env.DIRECT_URL).toBe(localUrl(54329));
    for (const k of ["PREVIEW_DIRECT_URL", "PRODUCTION_DB_GATE_URL", "MJU_DB_OPERATION", "MJU_DB_APPROVAL_REFERENCE"]) expect(env[k]).toBeUndefined();
    expect(env.KEEP).toBe("1");
    expect(databaseTarget(env.DATABASE_URL)).toBe("local");
  });

  // 2026-12-16 PR #96 독립 검증 B1: psql은 DATABASE_URL을 읽지 않아, 상속 PGHOSTADDR(원격)·기본 소켓(실제 로컬 Postgres)으로 갔다.
  it("points libpq clients (psql) at the local server and drops every inherited PG* variable", () => {
    const env = childEnv({
      PGHOST: "db.example", PGHOSTADDR: "192.0.2.1", PGPORT: "5432", PGUSER: "admin", PGPASSWORD: "pw", PGDATABASE: "prod",
      PGPASSFILE: "/x/.pgpass", PGSERVICE: "prod", PGSERVICEFILE: "/x/svc", PGSSLMODE: "require", PGSSLROOTCERT: "/x/ca",
      PGOPTIONS: "-c role=admin", PGSYSCONFDIR: "/x", PGAPPNAME: "a", PSQLRC: "/x/psqlrc",
    }, 54329);
    expect({ PGHOST: env.PGHOST, PGPORT: env.PGPORT, PGUSER: env.PGUSER, PGPASSWORD: env.PGPASSWORD, PGDATABASE: env.PGDATABASE, PGSSLMODE: env.PGSSLMODE })
      .toEqual({ PGHOST: "127.0.0.1", PGPORT: "54329", PGUSER: "postgres", PGPASSWORD: "postgres", PGDATABASE: "postgres", PGSSLMODE: "disable" });
    for (const k of ["PGHOSTADDR", "PGPASSFILE", "PGSERVICE", "PGSERVICEFILE", "PGSSLROOTCERT", "PGOPTIONS", "PGSYSCONFDIR", "PGAPPNAME"]) expect(env[k], k).toBeUndefined();
    expect(env.PSQLRC).not.toBe("/x/psqlrc");
    expect(Object.keys(env).filter((k) => k.startsWith("PG")).sort()).toEqual(["PGDATABASE", "PGHOST", "PGPASSWORD", "PGPORT", "PGSSLMODE", "PGUSER"]);
  });

  it("accepts only an unprivileged numeric port", () => {
    expect(localPort({})).toBe(54329);
    expect(localPort({ MJU_LOCAL_DB_PORT: "55432" })).toBe(55432);
    for (const bad of ["80", "5432; rm", "99999", "0x1f90", ""]) expect(() => localPort({ MJU_LOCAL_DB_PORT: bad })).toThrow();
  });

  it("rejects unknown commands and options", () => {
    expect(parseArgs(["run", "--reset", "--", "npm", "test"])).toEqual({ command: "run", reset: true, commandArgs: ["npm", "test"] });
    expect(parseArgs(["up"])).toEqual({ command: "up", reset: false, commandArgs: [] });
    expect(() => parseArgs(["drop"])).toThrow();
    expect(() => parseArgs(["run"])).toThrow();
    expect(() => parseArgs(["up", "--force"])).toThrow();
    expect(() => parseArgs(["reset", "--", "x"])).toThrow();
    expect(() => parseArgs(["run", "--", "git", "push"])).toThrow();
    expect(() => parseArgs(["run", "--", "bash", "-c", "x"])).toThrow();
  });

  it("allows one socket client unless a bounded number is asked for", () => {
    expect(localMaxConnections({})).toBe(1);
    expect(localMaxConnections({ MJU_LOCAL_DB_MAX_CONNECTIONS: "4" })).toBe(4);
    for (const bad of ["0", "33", "-1", "x", "4 "]) expect(() => localMaxConnections({ MJU_LOCAL_DB_MAX_CONNECTIONS: bad })).toThrow();
  });

  it("passes this run's token to the child and never an inherited one", () => {
    const token = "0f8fad5b-d9cb-469f-a165-70867728950e";
    expect(childEnv({ MJU_LOCAL_TEST_DB_TOKEN: "stale" }, 54329, token).MJU_LOCAL_TEST_DB_TOKEN).toBe(token);
    expect(childEnv({ MJU_LOCAL_TEST_DB_TOKEN: "stale" }, 54329).MJU_LOCAL_TEST_DB_TOKEN).toBeUndefined();
  });

  describe("assertLocalTestDatabase (a localhost URL is not proof: a tunnel can lead to a remote DB)", () => {
    const token = "0f8fad5b-d9cb-469f-a165-70867728950e";
    const env = { MJU_LOCAL_TEST_DB: "1", MJU_LOCAL_TEST_DB_TOKEN: token };
    const dbWith = (rows: Array<{ token: string }>) => ({ query: async () => ({ rows }) });
    const dbWithoutMarker = { query: async () => { throw new Error('relation "mju_local_test.instance" does not exist'); } };

    it("accepts the database that holds exactly this run's token", async () => {
      await expect(assertLocalTestDatabase(dbWith([{ token }]), env)).resolves.toBeUndefined();
    });

    it("refuses a database without the marker (e.g. a tunnel to Preview)", async () => {
      await expect(assertLocalTestDatabase(dbWithoutMarker, env)).rejects.toThrow(/no local-test-db marker/);
    });

    it("refuses another run's token, several rows, or none", async () => {
      await expect(assertLocalTestDatabase(dbWith([{ token: "6ec0bd7f-11c0-43da-975e-2a8ad9ebae0b" }]), env)).rejects.toThrow(/not the one/);
      await expect(assertLocalTestDatabase(dbWith([{ token }, { token }]), env)).rejects.toThrow(/not the one/);
      await expect(assertLocalTestDatabase(dbWith([]), env)).rejects.toThrow(/not the one/);
    });

    it("refuses before querying when the environment has no well-formed token", async () => {
      let asked = false;
      const db = { query: async () => { asked = true; return { rows: [{ token }] }; } };
      for (const bad of [{}, { MJU_LOCAL_TEST_DB: "1" }, { MJU_LOCAL_TEST_DB: "1", MJU_LOCAL_TEST_DB_TOKEN: "x' OR '1'='1" }, { MJU_LOCAL_TEST_DB_TOKEN: token }]) {
        await expect(assertLocalTestDatabase(db, bad)).rejects.toThrow(/no run token/);
      }
      expect(asked).toBe(false);
    });
  });

  it("stamps a token into the served database, replacing an older run's", async () => {
    const sql: string[] = [];
    const params: unknown[][] = [];
    const db = { exec: async (s: string) => { sql.push(s); }, query: async (s: string, p: unknown[] = []) => { sql.push(s); params.push(p); } };
    await stampLocalTestDatabase(db, "0f8fad5b-d9cb-469f-a165-70867728950e");
    expect(sql.join("\n")).toMatch(/DELETE FROM mju_local_test\.instance/);
    expect(params).toEqual([["0f8fad5b-d9cb-469f-a165-70867728950e"]]);
    await expect(stampLocalTestDatabase(db, "not-a-uuid")).rejects.toThrow();
  });

  it("keeps its data under the gitignored .local-db folder", () => {
    expect(DATA_DIR.replaceAll("\\", "/")).toMatch(/\/\.local-db\/pglite$/);
  });
});
