import { describe, expect, it } from "vitest";
import { childEnv, localMaxConnections, localPort, localUrl, parseArgs, DATA_DIR } from "./local-test-db.mjs";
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
    for (const k of ["PREVIEW_DIRECT_URL", "PRODUCTION_DB_GATE_URL", "PGHOST", "PGPASSWORD", "MJU_DB_OPERATION", "MJU_DB_APPROVAL_REFERENCE"]) expect(env[k]).toBeUndefined();
    expect(env.KEEP).toBe("1");
    expect(databaseTarget(env.DATABASE_URL)).toBe("local");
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

  it("keeps its data under the gitignored .local-db folder", () => {
    expect(DATA_DIR.replaceAll("\\", "/")).toMatch(/\/\.local-db\/pglite$/);
  });
});
