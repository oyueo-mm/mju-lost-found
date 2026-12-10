import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { vercelScopeArgs } from "./vercelScope.mjs";

const TEAM = "team_5d9j3Be183hpjplX8uyfPKsP";

describe("vercelScopeArgs (project-scoped token, first CI Preview 2026-12-10)", () => {
  it("pins the linked team for an interactive login", () => {
    expect(vercelScopeArgs({}, TEAM)).toEqual(["--scope", TEAM]);
    expect(vercelScopeArgs({ VERCEL_TOKEN: "" }, TEAM)).toEqual(["--scope", TEAM]);
  });

  it("passes no --scope when the token comes from VERCEL_TOKEN (the CLI would load /v2/user first)", () => {
    expect(vercelScopeArgs({ VERCEL_TOKEN: "x" }, TEAM)).toEqual([]);
  });

  it("still requires a valid linked team", () => {
    expect(() => vercelScopeArgs({}, undefined)).toThrow();
    expect(() => vercelScopeArgs({ VERCEL_TOKEN: "x" }, "oyueo")).toThrow();
    expect(() => vercelScopeArgs({}, "team_x; rm -rf /")).toThrow();
  });
});

describe("deploy.mjs uses the helper for every Vercel CLI call", () => {
  const src = readFileSync(join(__dirname, "deploy.mjs"), "utf8");
  it("has no hard-coded --scope left", () => {
    expect(src).toContain("vercelScopeArgs(process.env, scope)");
    expect(src).not.toMatch(/"--scope"|--scope \$\{/);
  });

  it("reads the deployment back with the full-URL curl form (--deployment loads /v2/user first)", () => {
    expect(src).toContain('vercel curl "${url}/"');
    expect(src).not.toMatch(/vercel curl[^\n]*--deployment/);
  });
});

describe("deploy-preview.yml confirms the commit with the full-URL curl form", () => {
  const wf = readFileSync(join(__dirname, "../../.github/workflows/deploy-preview.yml"), "utf8");
  it("does not use vercel curl --deployment", () => {
    expect(wf).toContain('vercel curl "$url/api/version" --');
    expect(wf).not.toMatch(/vercel curl[^\n]*--deployment/);
  });
});
