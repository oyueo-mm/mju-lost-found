// Preview smoke (scripts/e2e/preview-smoke.mjs): where the bypass key may go, and what counts as a failure.
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { checkBase, extractKey, judge, isNoise, summarize, bypassCookies, newSmokeContext, VIEWS, PAGES } from "./preview-smoke.mjs";

describe("checkBase", () => {
  it("sends the bypass key only to Preview hosts of mju-find-preview", () => {
    expect(checkBase("https://mju-lost-found-preview.vercel.app", true).ok).toBe(true);
    expect(checkBase("https://mju-find-preview-fekxjd3xq-oyueo.vercel.app", true).ok).toBe(true);
    for (const bad of [
      "https://mju-find.vercel.app", // Production
      "https://mju-lost-found-vercel-abc123def-oyueo.vercel.app", // the Production project's preview URLs
      "https://mju-lost-found-preview.vercel.app.evil.example",
      "https://mju-lost-found-preview.vercel.app/",
      "http://mju-lost-found-preview.vercel.app",
      "http://127.0.0.1:3000",
      undefined,
    ]) expect(checkBase(bad as string, true).ok).toBe(false);
  });

  it("allows a local server only without a key", () => {
    expect(checkBase("http://127.0.0.1:3199", false).ok).toBe(true);
    expect(checkBase("http://localhost:3199", false).ok).toBe(false);
  });
});

describe("extractKey", () => {
  it("returns only an automation-bypass key of the expected shape", () => {
    const key = "A".repeat(32);
    expect(extractKey({ protectionBypass: { [key]: { scope: "automation-bypass" } } })).toBe(key);
    expect(extractKey({ protectionBypass: { [key]: { scope: "shareable-link" } } })).toBeNull();
    expect(extractKey({ protectionBypass: { "bad key!": { scope: "automation-bypass" } } })).toBeNull();
    expect(extractKey({})).toBeNull();
    expect(extractKey(null)).toBeNull();
  });
});

describe("the key never enters the browser (2026-12-16 #115 verification B1)", () => {
  const base = "https://mju-lost-found-preview.vercel.app";
  const fakeBrowser = () => {
    const seen = { options: [] as unknown[], cookies: [] as unknown[] };
    const browser = {
      newContext: async (o: unknown) => { seen.options.push(o); return { addCookies: async (c: unknown[]) => { seen.cookies.push(...c); } }; },
    };
    return { browser, seen };
  };

  it("keeps only Vercel bypass cookies with a plain token value", () => {
    expect(bypassCookies([
      "_vercel_jwt=eyJhbGciOi.J9-x_y; Path=/; Secure; HttpOnly; SameSite=Lax",
      "other=1; Path=/",
      "_vercel_jwt=bad value; Path=/",
      "  _vercel_x=abc",
    ])).toEqual([{ name: "_vercel_jwt", value: "eyJhbGciOi.J9-x_y" }, { name: "_vercel_x", value: "abc" }]);
    expect(bypassCookies(undefined as unknown as string[])).toEqual([]);
  });

  it("context carries no header; cookies are host-only for the Preview base", async () => {
    const { browser, seen } = fakeBrowser();
    await newSmokeContext(browser, VIEWS[0], base, [{ name: "_vercel_jwt", value: "t" }]);
    expect(seen.options[0]).not.toHaveProperty("extraHTTPHeaders");
    expect(JSON.stringify(seen.options[0])).not.toMatch(/bypass/i);
    expect(seen.cookies).toEqual([{ name: "_vercel_jwt", value: "t", url: base, secure: true, httpOnly: true, sameSite: "Lax" }]);
    expect(seen.cookies[0]).not.toHaveProperty("domain");
  });

  it("the script sets no browser-wide header and routes nothing", () => {
    const src = readFileSync(new URL("./preview-smoke.mjs", import.meta.url), "utf8").replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, "");
    expect(src).not.toMatch(/extraHTTPHeaders|setExtraHTTPHeaders|\.route\(/);
    expect(src.match(/x-vercel-protection-bypass/g)).toHaveLength(1); // the single Node fetch to the checked host
  });
});

describe("judge/summarize", () => {
  const ok = { status: 200, overflow: 0, pageErrors: [], consoleErrors: 0, navigation: null };

  it("passes a clean page and names each fault without page text", () => {
    expect(judge(ok)).toEqual([]);
    expect(judge({ ...ok, status: 500 })).toEqual(["status 500"]);
    expect(judge({ ...ok, status: null, navigation: "Timeout 45000ms exceeded" })).toEqual(["status none", "navigation: Timeout 45000ms exceeded"]);
    expect(judge({ ...ok, overflow: 1 })).toEqual([]);
    expect(judge({ ...ok, overflow: 30 })).toEqual(["horizontal overflow 30px"]);
    expect(judge({ ...ok, consoleErrors: 2 })).toEqual(["console error x2"]);
    expect(judge({ ...ok, pageErrors: ["x".repeat(300)] })[0].length).toBeLessThan(130);
  });

  it("ignores CSP report-only notices", () => {
    expect(isNoise("[Report Only] Refused to load the script")).toBe(true);
    expect(isNoise("TypeError: x is undefined")).toBe(false);
  });

  it("fails on a wrong commit even when every page passes", () => {
    const results = [{ view: "v", path: "/", reasons: [] }];
    expect(summarize(results, { status: 200, gitSha: "a".repeat(40), expected: "a".repeat(40) }).ok).toBe(true);
    expect(summarize(results, { status: 200, gitSha: "b".repeat(40), expected: "a".repeat(40) }).ok).toBe(false);
    expect(summarize(results, { status: 401, gitSha: null, expected: null }).ok).toBe(false);
  });

  it("keeps the page×view matrix small (each render costs Vercel Active CPU)", () => {
    expect(VIEWS.length * PAGES.length).toBeLessThanOrEqual(21);
  });
});
