import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { main, REGION, safeOutputs, setupScript, STEPS, stepCommand } from "../../.github/tools/production-backup/sandbox.mjs";

const everything = {
  BACKUP_DATABASE_URL: "db-url-value", SUPABASE_S3_ACCESS_KEY_ID: "s3-id-value", SUPABASE_S3_SECRET_ACCESS_KEY: "s3-secret-value",
  MIGRATIONS: "20260101000000_x", AGE_RECIPIENTS: "age1", KIND: "daily", BACKUP_STORE: "r2:x", BACKUP_STORE_TOKEN: "store-token-value",
  VERCEL_SANDBOX_TOKEN: "vercel-token-value", GITHUB_SHA: "a".repeat(40), GITHUB_RUN_ID: "1", GITHUB_RUN_ATTEMPT: "1", PATH: "/usr/bin",
};
const secrets = ["BACKUP_DATABASE_URL", "SUPABASE_S3_SECRET_ACCESS_KEY", "BACKUP_STORE_TOKEN", "VERCEL_SANDBOX_TOKEN"] as const;

describe("backup in the Seoul sandbox", () => {
  it("runs in the region the privacy policy names", () => {
    expect(REGION).toBe("icn1");
  });
  it("passes each step only its own credential, and the Vercel token to none", () => {
    const received = (step: string) => secrets.filter((k) => k in stepCommand(step, everything).env);
    expect(Object.keys(STEPS)).toEqual(["dump", "check", "seal", "publish"]);
    expect(received("dump")).toEqual(["BACKUP_DATABASE_URL", "SUPABASE_S3_SECRET_ACCESS_KEY"]);
    expect(received("check")).toEqual([]);
    expect(received("seal")).toEqual([]);
    expect(received("publish")).toEqual(["BACKUP_STORE_TOKEN"]);
    expect("PATH" in stepCommand("dump", everything).env).toBe(false); // the sandbox keeps its own
  });
  it("refuses an unknown step and a step without its settings", () => {
    expect(() => stepCommand("constructor", everything)).toThrow(/dump, check, seal or publish/);
    expect(() => stepCommand("publish", { ...everything, BACKUP_STORE_TOKEN: "" })).toThrow(/BACKUP_STORE_TOKEN/);
  });
  it("lets only the known outputs back to the runner", () => {
    expect(safeOutputs("tag=backup-1\nsha256=ab12\noverdue=0\nPATH=/tmp\ntag=a b\n::add-mask::x\n")).toEqual(["tag=backup-1", "sha256=ab12", "overdue=0"]);
  });
  it("installs the tools from exactly this commit", () => {
    const script = setupScript("b".repeat(40));
    expect(script).toContain(`fetch -q --depth 1 https://github.com/oyueo-mm/mju-lost-found.git ${"b".repeat(40)}`);
    expect(script).toContain("install.sh");
    expect(() => setupScript("vercel; rm -rf /")).toThrow(/not a commit/);
  });
});

/** A stand-in for the SDK class: records what would be sent to Vercel. */
function fakeSdk({ region = "icn1", exitCode = 0, files = {} as Record<string, string>, getStatus = 0 } = {}) {
  const calls: { what: string; args?: unknown }[] = [];
  const sandbox = {
    currentSession: () => ({ region }),
    runCommand: async (command: { args: string[] }) => {
      calls.push({ what: "command", args: command });
      const read = /^cat (\S+)/.exec(command.args[1]);
      return { exitCode: read ? 0 : exitCode, stdout: async () => (read ? (files[path.basename(read[1])] ?? "") : "") };
    },
    stop: async () => void calls.push({ what: "stop" }),
    delete: async () => void calls.push({ what: "delete" }),
  };
  const Sandbox = {
    create: async (args: unknown) => (calls.push({ what: "create", args }), sandbox),
    get: async (args: unknown) => {
      calls.push({ what: "get", args });
      if (getStatus) throw Object.assign(new Error("api"), { response: { status: getStatus } });
      return sandbox;
    },
  };
  return { calls, Sandbox };
}
const runner = { ...everything, VERCEL_SANDBOX_TEAM_ID: "team", VERCEL_SANDBOX_PROJECT_ID: "prj" };

describe("the runner side", () => {
  it("creates a non-persistent machine in Seoul without any Production credential", async () => {
    const { calls, Sandbox } = fakeSdk();
    await main(["create"], runner, Sandbox);
    expect(calls[0].args).toMatchObject({ region: "icn1", persistent: false, name: "mju-backup-1-1", projectId: "prj" });
    for (const k of secrets.filter((s) => s !== "VERCEL_SANDBOX_TOKEN")) expect(JSON.stringify(calls)).not.toContain(everything[k]);
  });
  it("sends nothing to a machine that is running somewhere else", async () => {
    const { calls, Sandbox } = fakeSdk({ region: "iad1" });
    await expect(main(["create"], runner, Sandbox)).rejects.toThrow(/Seoul/);
    expect(calls.map((c) => c.what)).toEqual(["create"]);
  });
  it("brings the outputs back, and keeps the step's own failure", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "sandbox-test-"));
    const GITHUB_OUTPUT = path.join(dir, "out");
    try {
      const { Sandbox } = fakeSdk({ exitCode: 3, files: { output: "tag=backup-1\nevil=1\n" } });
      await expect(main(["run", "publish"], { ...runner, GITHUB_OUTPUT }, Sandbox)).rejects.toThrow(/exit 3/);
      expect(readFileSync(GITHUB_OUTPUT, "utf8")).toBe("tag=backup-1\n");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
  it("deletes the machine, and accepts that there is none", async () => {
    const there = fakeSdk();
    await main(["remove"], runner, there.Sandbox);
    expect(there.calls.map((c) => c.what)).toEqual(["get", "stop", "delete"]);
    await expect(main(["remove"], runner, fakeSdk({ getStatus: 404 }).Sandbox)).resolves.toBeUndefined();
    await expect(main(["remove"], runner, fakeSdk({ getStatus: 500 }).Sandbox)).rejects.toThrow();
  });
});
