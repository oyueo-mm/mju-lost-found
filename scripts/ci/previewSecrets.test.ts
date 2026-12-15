// register-preview-secrets.mjs core logic: validation and partial-failure cleanup. No network.
import { EventEmitter } from "node:events";
import { describe, expect, it, vi } from "vitest";
import { checkEnvVars, checkPreviewEnv, checkTokenScope, readHidden, storeSecrets, tokenFormatProblem } from "../../.github/tools/secrets/core.mjs";

const pooler = (ref: string, port: string) => `postgresql://postgres.${ref}:pw@aws-0-x.pooler.supabase.com:${port}/postgres`;
const goodEnv = (ref = "prevref") => ({
  DATABASE_URL: pooler(ref, "6543"), DIRECT_URL: pooler(ref, "5432"), NEXT_PUBLIC_SUPABASE_URL: `https://${ref}.supabase.co`,
});

describe("checkPreviewEnv", () => {
  it("accepts a Preview env", () => expect(checkPreviewEnv(goodEnv(), "prodref")).toEqual([]));
  it("rejects equal refs", () => expect(checkPreviewEnv(goodEnv("prodref"), "prodref").length).toBeGreaterThan(0));
  it("rejects wrong ports and non-pooler hosts", () => {
    const e = { ...goodEnv(), DATABASE_URL: pooler("prevref", "5432"), DIRECT_URL: "postgresql://postgres.prevref:pw@db.x.supabase.co:5432/p" };
    expect(checkPreviewEnv(e, null).join(" ")).toMatch(/port is not 6543/);
    expect(checkPreviewEnv(e, null).join(" ")).toMatch(/not a Supabase pooler/);
  });
  it("rejects a URL for another project", () => {
    expect(checkPreviewEnv({ ...goodEnv(), DATABASE_URL: pooler("other", "6543") }, null).join(" ")).toMatch(/not for the Preview/);
  });
  it("reports missing keys", () => expect(checkPreviewEnv({}, null)).toHaveLength(3));
});

describe("checkEnvVars / checkTokenScope", () => {
  const project = { orgId: "team_1", projectId: "prj_1" };
  it("matches vars", () => expect(checkEnvVars({ VERCEL_ORG_ID: "team_1", VERCEL_PROJECT_ID: "prj_1", PREVIEW_SUPABASE_URL: "https://prevref.supabase.co" }, project, "prevref")).toEqual([]));
  it("flags mismatches", () => expect(checkEnvVars({ VERCEL_ORG_ID: "x", VERCEL_PROJECT_ID: "prj_1", PREVIEW_SUPABASE_URL: "https://other.supabase.co" }, project, "prevref")).toHaveLength(2));
});

describe("checkTokenScope (dashboard token must be limited to this project, fail-closed)", () => {
  const ok = { status: 200, body: { id: "prj_1", name: "app" } };
  const scoped = { project: ok, deployments: { status: 200, body: { deployments: [] } }, user: { status: 403, body: null }, list: { status: 403, body: null }, cli: true };
  it("accepts a project-scoped token", () => {
    expect(checkTokenScope(scoped, "prj_1")).toEqual([]);
    expect(checkTokenScope({ ...scoped, list: { status: 200, body: { projects: [{ id: "prj_1" }] } } }, "prj_1")).toEqual([]);
  });
  it("rejects a team or full-account token (can read the account)", () => {
    expect(checkTokenScope({ ...scoped, user: { status: 200, body: { user: {} } } }, "prj_1").join(" ")).toMatch(/NOT project-scoped/);
  });
  it("rejects a token that sees other projects", () => {
    expect(checkTokenScope({ ...scoped, list: { status: 200, body: { projects: [{ id: "prj_1" }, { id: "prj_2" }] } } }, "prj_1").join(" ")).toMatch(/1 other project/);
  });
  it("rejects a token for another project or without deployment access", () => {
    expect(checkTokenScope({ ...scoped, project: { status: 403, body: null } }, "prj_1")).toHaveLength(1);
    expect(checkTokenScope({ ...scoped, project: { status: 200, body: { id: "prj_9" } } }, "prj_1")).toHaveLength(1);
    expect(checkTokenScope({ ...scoped, deployments: { status: 403, body: null } }, "prj_1")).toHaveLength(1);
  });
  it("inconclusive probes and a failed or skipped CLI check are rejected", () => {
    expect(checkTokenScope({ ...scoped, user: { status: null, body: null } }, "prj_1").join(" ")).toMatch(/inconclusive/);
    expect(checkTokenScope({ ...scoped, list: { status: 500, body: null } }, "prj_1").join(" ")).toMatch(/inconclusive/);
    expect(checkTokenScope({ ...scoped, cli: false }, "prj_1").join(" ")).toMatch(/CLI could not/);
    expect(checkTokenScope({ ...scoped, cli: null }, "prj_1").join(" ")).toMatch(/did not run/);
    expect(checkTokenScope(undefined, "prj_1").length).toBeGreaterThan(3);
  });
});

describe("token input", () => {
  it("format: only the bare token", () => {
    expect(tokenFormatProblem("AbC123def456GHI789jkl0")).toBeNull();
    expect(tokenFormatProblem("vcp_AbC123def456GHI789jkl0")).toBeNull();
    expect(tokenFormatProblem("")).toMatch(/no token/);
    expect(tokenFormatProblem("abc def ghi jkl mno pqr")).toMatch(/whitespace/);
    expect(tokenFormatProblem('"AbC123def456GHI789jkl0"')).toMatch(/unexpected/);
    expect(tokenFormatProblem("short")).toMatch(/unexpected/);
  });
  const fakeTty = (isTTY = true) => {
    const input = Object.assign(new EventEmitter(), { isTTY, raw: [] as boolean[], setRawMode(v: boolean) { this.raw.push(v); }, resume() {}, pause() {} });
    const written: string[] = [];
    return { input, output: { write: (s: string) => written.push(s) }, written };
  };
  it("reads without echo and restores the terminal", async () => {
    const t = fakeTty();
    const p = readHidden("token: ", { input: t.input as never, output: t.output as never });
    t.input.emit("data", Buffer.from("secretX"));
    t.input.emit("data", Buffer.from("\u007fYZ\r"));
    await expect(p).resolves.toBe("secretYZ");
    expect(t.written.join("")).toBe("token: \n"); // the value is never written back
    expect(t.input.raw).toEqual([true, false]);
    expect(t.input.listenerCount("data")).toBe(0);
  });
  it("Ctrl+C aborts, and a non-TTY stdin is refused", async () => {
    const t = fakeTty();
    const p = readHidden("token: ", { input: t.input as never, output: t.output as never });
    t.input.emit("data", Buffer.from("abc\u0003"));
    await expect(p).rejects.toMatchObject({ code: "ABORT" });
    expect(t.input.raw).toEqual([true, false]);
    const n = fakeTty(false);
    await expect(readHidden("token: ", { input: n.input as never, output: n.output as never })).rejects.toMatchObject({ code: "NOT_TTY" });
  });
});

describe("storeSecrets partial failure", () => {
  const base = () => ({
    dbSecrets: { PREVIEW_DATABASE_URL: "a", PREVIEW_DIRECT_URL: "b" }, tokenName: "VERCEL_TOKEN", tokenValue: "t",
    preflight: vi.fn(async () => {}), storeSecret: vi.fn(async (_n: string, _v: string): Promise<void> => {}), deleteToken: vi.fn(async () => {}),
  });
  it("stores DB secrets first and the token last", async () => {
    const o = base();
    const r = await storeSecrets(o);
    expect(r.ok).toBe(true);
    expect(o.storeSecret.mock.calls.map((c) => c[0])).toEqual(["PREVIEW_DATABASE_URL", "PREVIEW_DIRECT_URL", "VERCEL_TOKEN"]);
    expect(o.deleteToken).not.toHaveBeenCalled();
  });
  it("preflight failure: nothing stored, token deleted", async () => {
    const o = base(); o.preflight.mockRejectedValue(new Error("nope"));
    const r = await storeSecrets(o);
    expect(r).toMatchObject({ ok: false, stored: [], tokenDeleted: true, tokenSecretUncertain: false });
    expect(o.storeSecret).not.toHaveBeenCalled();
  });
  it("failure on 2nd DB secret never touches VERCEL_TOKEN", async () => {
    const o = base(); o.storeSecret.mockImplementation(async (n: string) => { if (n === "PREVIEW_DIRECT_URL") throw new Error("boom"); });
    const r = await storeSecrets(o);
    expect(r).toMatchObject({ ok: false, stored: ["PREVIEW_DATABASE_URL"], tokenDeleted: true, tokenSecretUncertain: false });
    expect(o.storeSecret.mock.calls.map((c) => c[0])).not.toContain("VERCEL_TOKEN");
  });
  it("failure on the token PUT is reported as uncertain", async () => {
    const o = base(); o.storeSecret.mockImplementation(async (n: string) => { if (n === "VERCEL_TOKEN") throw new Error("net"); });
    const r = await storeSecrets(o);
    expect(r).toMatchObject({ ok: false, tokenDeleted: true, tokenSecretUncertain: true });
  });
  it("dashboard token (no deleteToken): failure leaves VERCEL_TOKEN untouched and reports not deleted", async () => {
    const o = { ...base(), deleteToken: undefined };
    o.storeSecret.mockImplementation(async (n: string) => { if (n === "PREVIEW_DIRECT_URL") throw new Error("boom"); });
    const r = await storeSecrets(o);
    expect(r).toMatchObject({ ok: false, stored: ["PREVIEW_DATABASE_URL"], tokenDeleted: false, tokenSecretUncertain: false });
    expect(r.deleteError).toBeUndefined();
  });
  it("reports when token deletion fails", async () => {
    const o = base(); o.preflight.mockRejectedValue(new Error("x")); o.deleteToken.mockRejectedValue(new Error("403"));
    const r = await storeSecrets(o);
    expect(r.tokenDeleted).toBe(false);
    expect((r.deleteError as Error).message).toBe("403");
  });
});

describe("owner-run tools avoid DEP0190 (Node 24: args + shell: true)", () => {
  it("passes npm on Windows as one command string, never an args array with a shell", async () => {
    const { readFileSync } = await import("node:fs");
    const { join } = await import("node:path");
    for (const f of [".github/tools/secrets/register-preview-secrets.mjs", ".github/tools/setup/delivery-setup.mjs"]) {
      const src = readFileSync(join(__dirname, "../..", f), "utf8");
      expect(src, f).not.toMatch(/spawnSync\([^;]*\[[^;]*shell: process\.platform === "win32"/);
      expect(src, f).toContain('spawnSync(["npm", ...npmArgs].join(" ")');
    }
  });
});
