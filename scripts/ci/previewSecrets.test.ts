// register-preview-secrets.mjs core logic: validation and partial-failure cleanup. No network.
import { describe, expect, it, vi } from "vitest";
import { checkEnvVars, checkPreviewEnv, checkTokenScope, storeSecrets } from "../../.github/tools/secrets/core.mjs";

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
  it("scope: only own project is ok; lookup failure is rejected", () => {
    expect(checkTokenScope([{ id: "prj_1" }], "prj_1")).toEqual([]);
    expect(checkTokenScope(null, "prj_1")).toHaveLength(1); // fail-closed
    expect(checkTokenScope([{ id: "prj_1" }, { id: "prj_2" }], "prj_1")).toHaveLength(1);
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
  it("reports when token deletion fails", async () => {
    const o = base(); o.preflight.mockRejectedValue(new Error("x")); o.deleteToken.mockRejectedValue(new Error("403"));
    const r = await storeSecrets(o);
    expect(r.tokenDeleted).toBe(false);
    expect((r.deleteError as Error).message).toBe("403");
  });
});
